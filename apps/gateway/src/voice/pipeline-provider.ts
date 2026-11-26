import crypto from 'node:crypto';
import type {
  AsrStreamProvider,
  AsrStreamSession,
  RealtimeAudioChunk,
  RealtimeSessionConfig,
  RealtimeSessionHandle,
  RealtimeSessionProvider,
  RealtimeToolCallEvent,
  RealtimeVisionFrame,
  TtsStreamProvider,
  TtsStreamSession,
} from '@neeko/protocol';
import type { FastVoiceLlmClient, VoiceHistoryTurn } from './fast-voice-llm.js';
import { SentenceChunker } from './sentence-chunker.js';

export interface PipelineRealtimeProviderOptions {
  readonly asrProvider: AsrStreamProvider;
  readonly ttsProvider: TtsStreamProvider;
  readonly llmClient: FastVoiceLlmClient;
  readonly defaultVoiceId?: string;
  readonly ttsModel?: string;
}

/**
 * Wraps modular `ASR -> FastVoiceLLM -> SentenceChunker -> TTS` behind the
 * provider-agnostic `RealtimeSessionProvider` contract so upper layers stay decoupled
 * from whether voice runs via modular pipeline or native Speech-to-Speech API.
 */
export interface PipelineRealtimeSessionHandle extends RealtimeSessionHandle {
  /** Finalizes the current ASR utterance and triggers the assistant response turn. */
  commitAudio(): Promise<string>;
}

export class PipelineRealtimeSessionProvider implements RealtimeSessionProvider {
  public readonly providerId = 'modular-voice-pipeline';
  private readonly asrProvider: AsrStreamProvider;
  private readonly ttsProvider: TtsStreamProvider;
  private readonly llmClient: FastVoiceLlmClient;
  private readonly defaultVoiceId: string;
  private readonly ttsModel?: string;

  constructor(options: PipelineRealtimeProviderOptions) {
    this.asrProvider = options.asrProvider;
    this.ttsProvider = options.ttsProvider;
    this.llmClient = options.llmClient;
    this.defaultVoiceId = options.defaultVoiceId ?? 'female-shaonv';
    this.ttsModel = options.ttsModel;
  }

  public async connect(config: RealtimeSessionConfig): Promise<PipelineRealtimeSessionHandle> {
    const audioOutHandlers = new Set<(chunk: RealtimeAudioChunk) => void>();
    const transcriptHandlers = new Set<
      (ev: { role: 'user' | 'assistant'; text: string; isFinal: boolean }) => void
    >();
    const bargeInHandlers = new Set<() => void>();
    const toolCallHandlers = new Set<(ev: RealtimeToolCallEvent) => Promise<void> | void>();

    const history: VoiceHistoryTurn[] = [];
    let currentTurnId = 0;
    let activeAsr: AsrStreamSession | null = null;
    let activeTts: TtsStreamSession | null = null;
    let activeAbort: AbortController | null = null;
    let latestVisionBase64: string | undefined;
    let closed = false;

    const runAssistantText = async (userText: string, turnId: number) => {
      if (closed || turnId !== currentTurnId) return;
      const abortCtrl = new AbortController();
      activeAbort = abortCtrl;
      const chunker = new SentenceChunker();
      const tts = await this.ttsProvider.connect(turnId, {
        voiceId: config.voiceId ?? this.defaultVoiceId,
        model: this.ttsModel,
        sampleRateHz: 24_000,
      });
      if (closed || turnId !== currentTurnId) {
        await tts.abort();
        return;
      }
      activeTts = tts;
      tts.onPcmChunk((pcm) => {
        if (closed || turnId !== currentTurnId) return;
        for (const cb of audioOutHandlers) {
          cb({
            data: pcm,
            mimeType: 'audio/pcm',
            sampleRateHz: 24_000,
            timestampMs: Date.now(),
          });
        }
      });

      const visionPayload = latestVisionBase64;
      latestVisionBase64 = undefined;

      const res = await this.llmClient.streamTurn({
        systemPrompt: config.systemInstructions,
        history,
        userText,
        visionJpegBase64: visionPayload,
        signal: abortCtrl.signal,
        onTextDelta: (delta) => {
          if (closed || turnId !== currentTurnId) return;
          for (const cb of transcriptHandlers) {
            cb({ role: 'assistant', text: delta, isFinal: false });
          }
          for (const sentence of chunker.push(delta)) {
            void tts.pushTextDelta(sentence);
          }
        },
      });

      if (!closed && turnId === currentTurnId) {
        for (const rest of chunker.flush()) {
          await tts.pushTextDelta(rest);
        }
        await tts.finishText();
        if (res.fullText.trim()) {
          history.push({ role: 'user', text: userText });
          history.push({ role: 'assistant', text: res.fullText });
          for (const cb of transcriptHandlers) {
            cb({ role: 'assistant', text: res.fullText, isFinal: true });
          }
        }
        for (const tc of res.toolDispatchRequests) {
          const callId = `tc_${crypto.randomUUID()}`;
          for (const cb of toolCallHandlers) {
            await cb({
              callId,
              name: tc.toolName,
              arguments: { query: tc.query, label: tc.label },
            });
          }
        }
      }
    };

    const handle: PipelineRealtimeSessionHandle = {
      sessionId: config.sessionId,
      sendAudioChunk: async (chunk: RealtimeAudioChunk) => {
        if (closed) return;
        if (!activeAsr) {
          currentTurnId += 1;
          activeAsr = await this.asrProvider.startUtterance(currentTurnId);
          activeAsr.onPartial((text) => {
            for (const cb of transcriptHandlers) cb({ role: 'user', text, isFinal: false });
          });
        }
        await activeAsr.pushPcm(chunk.data);
      },
      commitAudio: async () => {
        if (closed || !activeAsr) return '';
        const asr = activeAsr;
        const turnId = currentTurnId;
        activeAsr = null;
        const finalText = (await asr.finishUtterance()).trim();
        if (!finalText || closed) return '';
        for (const cb of transcriptHandlers) {
          cb({ role: 'user', text: finalText, isFinal: true });
        }
        currentTurnId += 1;
        await runAssistantText(finalText, Math.max(turnId + 1, currentTurnId));
        return finalText;
      },
      sendVisionFrame: async (frame: RealtimeVisionFrame) => {
        if (closed) return;
        latestVisionBase64 = Buffer.from(frame.data).toString('base64');
      },
      sendTextInput: async (text: string) => {
        if (closed) return;
        currentTurnId += 1;
        await runAssistantText(text, currentTurnId);
      },
      interrupt: async () => {
        currentTurnId += 1;
        activeAbort?.abort();
        activeAbort = null;
        if (activeTts) {
          await activeTts.abort();
          activeTts = null;
        }
        if (activeAsr) {
          await activeAsr.abort();
          activeAsr = null;
        }
        for (const cb of bargeInHandlers) cb();
      },
      submitToolResult: async () => {},
      onAudioOutput: (cb) => {
        audioOutHandlers.add(cb);
        return () => audioOutHandlers.delete(cb);
      },
      onTranscript: (cb) => {
        transcriptHandlers.add(cb);
        return () => transcriptHandlers.delete(cb);
      },
      onBargeIn: (cb) => {
        bargeInHandlers.add(cb);
        return () => bargeInHandlers.delete(cb);
      },
      onToolCall: (cb) => {
        toolCallHandlers.add(cb);
        return () => toolCallHandlers.delete(cb);
      },
      disconnect: async () => {
        closed = true;
        await handle.interrupt();
      },
    };

    return handle;
  }
}
