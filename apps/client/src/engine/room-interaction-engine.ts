import type {
  AvatarGesture,
  RoomNeonTheme,
  RoomPropId,
  RoomWeatherCondition,
  RoomZoneId,
} from '@neeko/protocol';
import { clampDt } from './math.js';
import type { ActivityFocusKind, BaseMotionSlot, LifeMode } from './types.js';

export type InteractiveTargetId = RoomPropId | 'stage_rug';

export const LAMP_ESCALATION_WINDOW_SEC = 60;
const LAMP_RELIGHT_WALK_DELAY_SEC = 3.2;
const STAGE_EASTER_EGG_DURATION_SEC = 14;

const NEON_THEME_CYCLE: readonly RoomNeonTheme[] = [
  'cream_daily',
  'sakura_glow',
  'ice_focus',
  'party_pulse',
];

const WEATHER_CYCLE: readonly (RoomWeatherCondition | null)[] = [
  null,
  'rain',
  'snow',
  'storm',
  'clear',
];

export interface PropTapContext {
  lifeMode: LifeMode;
  currentNeonTheme?: RoomNeonTheme;
  currentWeatherOverride?: RoomWeatherCondition | null;
}

export interface PropTapOverride {
  waypointId: string;
  motion: BaseMotionSlot;
  focusKind: ActivityFocusKind;
  durationSec: number;
}

export interface PropTapOutcome {
  propId: InteractiveTargetId;
  zone: RoomZoneId;
  quipText: string;
  gesture: AvatarGesture;
  escalationLevel: number;
  summary: string;
  activityOverride: PropTapOverride | null;
  openDeskBrief: boolean;
  nextNeonTheme: RoomNeonTheme | null;
  nextWeatherOverride: RoomWeatherCondition | null | undefined;
  stageToggle: boolean;
  requestCloudReplyInRoom: boolean;
}

export interface RoomInteractionState {
  lampOn: boolean;
  cinemaPreviewActive: boolean;
  stageActive: boolean;
  stageClipName?: string;
  stageBeatPulse: number;
  lastNotificationQuip: string | null;
  notificationSeq: number;
}

/**
 * Pure TypeScript deterministic state machine for all 5 loft interactive props + stage easter egg.
 * Handles the 60s 3-stage desk lamp escalation (startled quip -> walk & relight -> 20s sofa sulk)
 * and stage dance beat pulse generation without per-frame allocations.
 */
export class RoomInteractionEngine {
  public readonly state: RoomInteractionState = {
    lampOn: true,
    cinemaPreviewActive: false,
    stageActive: false,
    stageClipName: undefined,
    stageBeatPulse: 0,
    lastNotificationQuip: null,
    notificationSeq: 0,
  };

  private elapsedSec = 0;
  private readonly lampOffTimestamps: number[] = [];
  private pendingRelightSec: number | null = null;
  private stageRemainingSec = 0;
  private stageClockSec = 0;

  public startStagePerformance(clipName?: string, durationSec = STAGE_EASTER_EGG_DURATION_SEC): void {
    this.state.stageActive = true;
    this.state.stageClipName = clipName;
    this.stageRemainingSec = durationSec;
    this.stageClockSec = 0;
  }

  public stopStagePerformance(): void {
    this.state.stageActive = false;
    this.state.stageClipName = undefined;
    this.state.stageBeatPulse = 0;
    this.stageRemainingSec = 0;
  }

  public step(rawDtSeconds: number): void {
    const dt = clampDt(rawDtSeconds);
    if (dt <= 0) return;
    this.elapsedSec += dt;

    // 1. Prune expired lamp-off timestamps outside 60s window
    const cutoff = this.elapsedSec - LAMP_ESCALATION_WINDOW_SEC;
    while (this.lampOffTimestamps.length > 0 && this.lampOffTimestamps[0]! < cutoff) {
      this.lampOffTimestamps.shift();
    }

    // 2. Auto-relight timer (Level 2: Neeko walks back to desk & turns lamp back on)
    if (this.pendingRelightSec !== null) {
      this.pendingRelightSec -= dt;
      if (this.pendingRelightSec <= 0) {
        this.pendingRelightSec = null;
        if (!this.state.lampOn) {
          this.state.lampOn = true;
          this.state.lastNotificationQuip = '哼，给你按回来了！再关小心我真的罢工哦。';
          this.state.notificationSeq += 1;
        }
      }
    }

    // 3. Stage easter egg rhythmic beatPulse (120 BPM smooth pulse) & auto-finish
    if (this.state.stageActive) {
      this.stageClockSec += dt;
      this.stageRemainingSec -= dt;
      // Sharp beat pulse peaking on every half-second (120 BPM)
      const beatPhase = (this.stageClockSec * 2) % 1;
      this.state.stageBeatPulse = Math.pow(1 - beatPhase, 1.8);
      if (this.stageRemainingSec <= 0) {
        this.stopStagePerformance();
      }
    } else {
      this.state.stageBeatPulse = 0;
    }
  }

  public handlePropTap(
    propId: InteractiveTargetId,
    ctx: PropTapContext,
  ): PropTapOutcome {
    switch (propId) {
      case 'desk_lamp': {
        if (this.state.lampOn) {
          this.state.lampOn = false;
          this.lampOffTimestamps.push(this.elapsedSec);
          const cutoff = this.elapsedSec - LAMP_ESCALATION_WINDOW_SEC;
          while (this.lampOffTimestamps.length > 0 && this.lampOffTimestamps[0]! < cutoff) {
            this.lampOffTimestamps.shift();
          }
          const level = Math.min(3, this.lampOffTimestamps.length);

          if (level === 1) {
            return {
              propId,
              zone: 'desk',
              quipText: '哇——干嘛突然关我台灯啦！黑漆漆的很难看清屏幕诶。',
              gesture: 'peek',
              escalationLevel: 1,
              summary: '主人关掉了 Neeko 的书桌暖光台灯',
              activityOverride: null,
              openDeskBrief: false,
              nextNeonTheme: null,
              nextWeatherOverride: undefined,
              stageToggle: false,
              requestCloudReplyInRoom: false,
            };
          }

          if (level === 2) {
            this.pendingRelightSec = LAMP_RELIGHT_WALK_DELAY_SEC;
            return {
              propId,
              zone: 'desk',
              quipText: '又关？！行吧我自己走回去按亮总行了吧，真是拿你没办法。',
              gesture: 'shrug',
              escalationLevel: 2,
              summary: '主人 60 秒内第 2 次关灯，Neeko 叉腰走回桌前准备自己按亮',
              activityOverride:
                ctx.lifeMode === 'stage_exclusive'
                  ? null
                  : {
                      waypointId: 'wp_desk_front',
                      motion: 'hands_on_hips',
                      focusKind: 'camera',
                      durationSec: 6.5,
                    },
              openDeskBrief: false,
              nextNeonTheme: null,
              nextWeatherOverride: undefined,
              stageToggle: false,
              requestCloudReplyInRoom: false,
            };
          }

          // Level 3 (>=3 times in 60s): dramatic 20s sofa sulk
          this.pendingRelightSec = null;
          return {
            propId,
            zone: 'sofa',
            quipText: '……不理你了！我要去沙发摆烂 20 秒，自己慢慢玩开关吧！',
            gesture: 'shrug',
            escalationLevel: 3,
            summary: '主人在 60 秒内连续关掉台灯 3 次，Neeko 生气走去沙发瘫坐 20 秒装死',
            activityOverride:
              ctx.lifeMode === 'stage_exclusive'
                ? null
                : {
                    waypointId: 'wp_sofa_seat',
                    motion: 'sit_idle',
                    focusKind: 'projection',
                    durationSec: 20,
                  },
            openDeskBrief: false,
            nextNeonTheme: null,
            nextWeatherOverride: undefined,
            stageToggle: false,
            requestCloudReplyInRoom: true,
          };
        }

        // Turning lamp back ON
        this.state.lampOn = true;
        this.pendingRelightSec = null;
        return {
          propId,
          zone: 'desk',
          quipText: '亮回来才对嘛，暖光这样看着顺眼多了。',
          gesture: 'nod',
          escalationLevel: 0,
          summary: '主人把书桌暖光台灯重新打开了',
          activityOverride: null,
          openDeskBrief: false,
          nextNeonTheme: null,
          nextWeatherOverride: undefined,
          stageToggle: false,
          requestCloudReplyInRoom: false,
        };
      }

      case 'retro_monitor': {
        return {
          propId,
          zone: 'desk',
          quipText: '呐，我把最近的观察日记和笔记整理好贴在屏幕简报里了。',
          gesture: 'nod',
          escalationLevel: 0,
          summary: '主人点开复古显示器查看 Neeko 的桌面日记简报',
          activityOverride: null,
          openDeskBrief: true,
          nextNeonTheme: null,
          nextWeatherOverride: undefined,
          stageToggle: false,
          requestCloudReplyInRoom: false,
        };
      }

      case 'neon_switch': {
        const curIdx = NEON_THEME_CYCLE.indexOf(ctx.currentNeonTheme ?? 'cream_daily');
        const nextTheme = NEON_THEME_CYCLE[(curIdx + 1) % NEON_THEME_CYCLE.length]!;
        return {
          propId,
          zone: 'desk',
          quipText: `灯带切换好啦，这个氛围色调还蛮衬我的阁楼吧？`,
          gesture: 'cheer',
          escalationLevel: 0,
          summary: `主人切换阁楼微霓虹灯带主题为 ${nextTheme}`,
          activityOverride: null,
          openDeskBrief: false,
          nextNeonTheme: nextTheme,
          nextWeatherOverride: undefined,
          stageToggle: false,
          requestCloudReplyInRoom: false,
        };
      }

      case 'window_sill': {
        const curWeather = ctx.currentWeatherOverride ?? null;
        const curIdx = WEATHER_CYCLE.indexOf(curWeather);
        const nextWeather = WEATHER_CYCLE[(curIdx + 1) % WEATHER_CYCLE.length]!;
        const goWindow =
          ctx.lifeMode === 'quiet_living' && (nextWeather === 'rain' || nextWeather === 'snow');
        return {
          propId,
          zone: 'window',
          quipText:
            nextWeather === 'rain'
              ? '下雨了吗……我去窗边听会儿雨声。'
              : nextWeather === 'snow'
                ? '居然飘雪了！窗台外面好好看。'
                : nextWeather === 'storm'
                  ? '哇，雷雨云过来了，幸好阁楼暖暖的。'
                  : nextWeather === null
                    ? '恢复同步真实窗外天气啦。'
                    : '窗外放晴了，阳光照进来好舒服。',
          gesture: 'idle',
          escalationLevel: 0,
          summary: `主人轻点落地窗台切换天气预览为 ${nextWeather ?? 'real_sync'}`,
          activityOverride: goWindow
            ? {
                waypointId: 'wp_window_stand',
                motion: 'idle',
                focusKind: 'window',
                durationSec: 16,
              }
            : null,
          openDeskBrief: false,
          nextNeonTheme: null,
          nextWeatherOverride: nextWeather,
          stageToggle: false,
          requestCloudReplyInRoom: false,
        };
      }

      case 'sofa_cushion': {
        return {
          propId,
          zone: 'sofa',
          quipText: '叫我过去坐嘛？那就勉强过去晃会儿腿好啦。',
          gesture: 'idle',
          escalationLevel: 0,
          summary: '主人拍了拍抱枕沙发招呼 Neeko 过去休息',
          activityOverride:
            ctx.lifeMode === 'stage_exclusive'
              ? null
              : {
                  waypointId: 'wp_sofa_seat',
                  motion: 'sit_idle',
                  focusKind: 'projection',
                  durationSec: 18,
                },
          openDeskBrief: false,
          nextNeonTheme: null,
          nextWeatherOverride: undefined,
          stageToggle: false,
          requestCloudReplyInRoom: false,
        };
      }

      case 'projection_wall': {
        this.state.cinemaPreviewActive = !this.state.cinemaPreviewActive;
        return {
          propId,
          zone: 'sofa',
          quipText: this.state.cinemaPreviewActive
            ? '电影墙反光开好啦！以后可以一起窝在沙发上看电影。'
            : '先把投影幕布收成待机画面咯。',
          gesture: 'cheer',
          escalationLevel: 0,
          summary: this.state.cinemaPreviewActive
            ? '主人开启了观影投影墙 Screen Bounce Light 预览'
            : '主人关闭了观影投影墙预览',
          activityOverride: null,
          openDeskBrief: false,
          nextNeonTheme: null,
          nextWeatherOverride: undefined,
          stageToggle: false,
          requestCloudReplyInRoom: false,
        };
      }

      case 'stage_rug': {
        if (this.state.stageActive) {
          this.stopStagePerformance();
          return {
            propId,
            zone: 'stage',
            quipText: '舞台律动收工～刚刚动作还不错吧？',
            gesture: 'wave',
            escalationLevel: 0,
            summary: 'Neeko 结束了中央舞台律动彩蛋',
            activityOverride: null,
            openDeskBrief: false,
            nextNeonTheme: null,
            nextWeatherOverride: undefined,
            stageToggle: false,
            requestCloudReplyInRoom: false,
          };
        }
        this.startStagePerformance(undefined, STAGE_EASTER_EGG_DURATION_SEC);
        return {
          propId,
          zone: 'stage',
          quipText: '嘿嘿，中央舞台模式启动！灯带跟我一起打拍子——',
          gesture: 'cheer',
          escalationLevel: 0,
          summary: '主人在中央舞台触发了 Neeko 霓虹律动彩蛋',
          activityOverride: null,
          openDeskBrief: false,
          nextNeonTheme: 'party_pulse',
          nextWeatherOverride: undefined,
          stageToggle: true,
          requestCloudReplyInRoom: false,
        };
      }
    }
  }
}
