using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using UniGLTF;
using UniGLTF.Utils;
using UniVRM10;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using Unity.Profiling;
using UnityEngine.Profiling;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using Debug = UnityEngine.Debug;

namespace NeekoG6Eval
{
    [InitializeOnLoad]
    public static class NeekoG6Capture
    {
        private const int Width = 1080;
        private const int Height = 852;

        static NeekoG6Capture()
        {
            EditorApplication.delayCall += RunOnceIfArmed;
        }

        private static void RunOnceIfArmed()
        {
            if (EditorApplication.isCompiling || EditorApplication.isUpdating)
            {
                EditorApplication.delayCall += RunOnceIfArmed;
                return;
            }

            string projRoot = Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
            string marker = Path.Combine(projRoot, ".autorun_g6");
            if (!File.Exists(marker)) return;

            File.Delete(marker);
            RunBenchmarkAndCapture();
        }

        private struct CaptureCase
        {
            public string Id;
            public float BaseFovDeg;
            public float AzimuthDeg;
            public float ElevationDeg;
            public float DistanceScale;
            public string TargetYMode;
            public float TargetYOffset;
            public float? KeyAzimuthOverride;
            public float HappyWeight;
            public float BlinkWeight;
        }

        [MenuItem("Neeko G6/Run URP Benchmark & Capture")]
        public static void RunBenchmarkAndCapture()
        {
            string projRoot = Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
            string repoRoot = Path.GetFullPath(Path.Combine(projRoot, "..", ".."));
            string vrmPath = Path.Combine(projRoot, "Assets", "Models", "neeko_g4_v1_png.vrm");
            if (!File.Exists(vrmPath))
            {
                vrmPath = Path.Combine(repoRoot, "assets", "derived", "neeko_g4_v1", "neeko_g4_v1_png.vrm");
            }
            if (!File.Exists(vrmPath))
            {
                Debug.LogError("[NeekoG6] Missing neeko_g4_v1_png.vrm at: " + vrmPath);
                return;
            }

            string outDir = Path.Combine(repoRoot, "docs", "rendering", "evidence", "qa_g6_unity_urp");
            Directory.CreateDirectory(outDir);

            EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);

            // Ensure URP pipeline asset is active (fallback to PC_RPAsset if GraphicsSettings is unset)
            var urpAsset = GraphicsSettings.currentRenderPipeline as UniversalRenderPipelineAsset;
            if (urpAsset == null)
            {
                urpAsset = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>("Assets/Settings/PC_RPAsset.asset");
                if (urpAsset != null)
                {
                    GraphicsSettings.defaultRenderPipeline = urpAsset;
                    QualitySettings.renderPipeline = urpAsset;
                }
            }
            if (urpAsset != null)
            {
                urpAsset.msaaSampleCount = 4;
                urpAsset.shadowDistance = 12f;
            }
            else
            {
                Debug.LogWarning("[NeekoG6] UniversalRenderPipelineAsset is null; check ProjectSettings/Graphics & Quality.");
            }

            // Load VRM 1.0 using URP MToon10 material generator
            var loadSw = Stopwatch.StartNew();
            var task = Vrm10.LoadPathAsync(
                vrmPath,
                canLoadVrm0X: true,
                controlRigGenerationOption: ControlRigGenerationOption.None,
                showMeshes: true,
                awaitCaller: new ImmediateCaller(),
                materialGenerator: new UrpVrm10MaterialDescriptorGenerator());
            Vrm10Instance vrm = task.GetAwaiter().GetResult();
            loadSw.Stop();

            if (vrm == null)
            {
                Debug.LogError("[NeekoG6] Vrm10.LoadPathAsync returned null.");
                return;
            }

            // Measure bounds and ground feet at y = 0
            vrm.transform.position = Vector3.zero;
            vrm.transform.rotation = Quaternion.identity;
            Bounds bounds = ComputeRendererBounds(vrm.gameObject);
            if (bounds.size.y > 0.1f)
            {
                vrm.transform.position = new Vector3(0f, -bounds.min.y, 0f);
                bounds = ComputeRendererBounds(vrm.gameObject);
            }
            float modelHeight = Mathf.Clamp(bounds.size.y, 0.8f, 2.4f);

            float headY = modelHeight * 0.87f;
            var anim = vrm.GetComponent<Animator>();
            if (anim != null)
            {
                var headBone = anim.GetBoneTransform(HumanBodyBones.Head);
                if (headBone != null && headBone.position.y > 0.3f)
                {
                    headY = headBone.position.y + 0.04f;
                }
            }

            // Empirical check on neeko_g4_v1_png.vrm in Unity left-handed coordinates:
            // UniVRM converts glTF (+Z front, +X char-left) by negating X -> front faces +Z, viewer-left is +X.
            // Thus azimuth 0 looks from +Z toward origin (forwardSign = +1f) and +azimuth orbits toward -X (xSign = -1f).
            float forwardSign = 1f;
            float xSign = -1f;

            // Background floor & backdrop matching NEEKO_G4_ANIME_PROFILE deep indigo (#0f1426)
            var camGo = new GameObject("G6Camera");
            var cam = camGo.AddComponent<Camera>();
            cam.clearFlags = CameraClearFlags.SolidColor;
            cam.backgroundColor = new Color(0.059f, 0.078f, 0.149f, 1f);
            cam.nearClipPlane = 0.05f;
            cam.farClipPlane = 50f;
            var uac = camGo.AddComponent<UniversalAdditionalCameraData>();
            uac.renderPostProcessing = true;
            uac.antialiasing = AntialiasingMode.SubpixelMorphologicalAntiAliasing;
            uac.antialiasingQuality = AntialiasingQuality.High;

            // Volume: ACES Tonemapping + mild HDR Bloom matching NEEKO_G4_ANIME_PROFILE
            var volGo = new GameObject("G6PostVolume");
            var vol = volGo.AddComponent<Volume>();
            vol.isGlobal = true;
            var profile = ScriptableObject.CreateInstance<VolumeProfile>();
            var tone = profile.Add<Tonemapping>(true);
            tone.mode.Override(TonemappingMode.ACES);
            var bloom = profile.Add<Bloom>(true);
            bloom.threshold.Override(1.8f);
            bloom.intensity.Override(0.18f);
            bloom.scatter.Override(0.34f);
            vol.sharedProfile = profile;

            // Lighting matching NEEKO_G4_ANIME_PROFILE (key 1.25 @ 32/32, fill 0.42 @ -55/18, rim 1.45, ambient 0.42)
            RenderSettings.ambientMode = AmbientMode.Flat;
            ColorUtility.TryParseHtmlString("#f2eeff", out Color ambCol);
            RenderSettings.ambientLight = ambCol.linear * 0.42f;

            var keyGo = new GameObject("G6KeyLight");
            var keyLight = keyGo.AddComponent<Light>();
            keyLight.type = LightType.Directional;
            ColorUtility.TryParseHtmlString("#fff0dc", out Color keyCol);
            keyLight.color = keyCol;
            keyLight.intensity = 1.25f;
            keyLight.shadows = LightShadows.Soft;
            SetDirectionalFromAzEl(keyLight.transform, 32f, 32f, forwardSign, xSign);

            var fillGo = new GameObject("G6FillLight");
            var fillLight = fillGo.AddComponent<Light>();
            fillLight.type = LightType.Directional;
            ColorUtility.TryParseHtmlString("#bcc8ff", out Color fillCol);
            fillLight.color = fillCol;
            fillLight.intensity = 0.42f;
            fillLight.shadows = LightShadows.None;
            SetDirectionalFromAzEl(fillLight.transform, -55f, 18f, forwardSign, xSign);

            var rimGo = new GameObject("G6RimLight");
            var rimLight = rimGo.AddComponent<Light>();
            rimLight.type = LightType.Directional;
            ColorUtility.TryParseHtmlString("#9fc2ff", out Color rimCol);
            rimLight.color = rimCol;
            rimLight.intensity = 1.45f;
            rimLight.shadows = LightShadows.None;
            SetDirectionalFromAzEl(rimLight.transform, 182f, 28f, forwardSign, xSign);

            var cases = new List<CaptureCase>
            {
                new CaptureCase { Id = "front_full", BaseFovDeg = 34f, AzimuthDeg = 0f, ElevationDeg = 4f, DistanceScale = 1.92f, TargetYMode = "full_center" },
                new CaptureCase { Id = "face_closeup", BaseFovDeg = 28f, AzimuthDeg = 0f, ElevationDeg = 2f, DistanceScale = 0.54f, TargetYMode = "head", TargetYOffset = 0.02f },
                new CaptureCase { Id = "left_45", BaseFovDeg = 34f, AzimuthDeg = -45f, ElevationDeg = 5f, DistanceScale = 1.45f, TargetYMode = "full_center", TargetYOffset = 0.14f },
                new CaptureCase { Id = "right_45", BaseFovDeg = 34f, AzimuthDeg = 45f, ElevationDeg = 5f, DistanceScale = 1.45f, TargetYMode = "full_center", TargetYOffset = 0.14f },
                new CaptureCase { Id = "left_side", BaseFovDeg = 34f, AzimuthDeg = -90f, ElevationDeg = 4f, DistanceScale = 1.85f, TargetYMode = "full_center" },
                new CaptureCase { Id = "right_side", BaseFovDeg = 34f, AzimuthDeg = 90f, ElevationDeg = 4f, DistanceScale = 1.85f, TargetYMode = "full_center" },
                new CaptureCase { Id = "back", BaseFovDeg = 34f, AzimuthDeg = 180f, ElevationDeg = 5f, DistanceScale = 1.92f, TargetYMode = "full_center" },
                new CaptureCase { Id = "hair_closeup", BaseFovDeg = 28f, AzimuthDeg = 28f, ElevationDeg = 18f, DistanceScale = 0.56f, TargetYMode = "hair", TargetYOffset = 0.005f },
                new CaptureCase { Id = "eye_closeup", BaseFovDeg = 28f, AzimuthDeg = 6f, ElevationDeg = 1f, DistanceScale = 0.34f, TargetYMode = "eye", TargetYOffset = 0.002f },
                new CaptureCase { Id = "expr_happy", BaseFovDeg = 28f, AzimuthDeg = 0f, ElevationDeg = 2f, DistanceScale = 0.54f, TargetYMode = "head", TargetYOffset = 0.02f, HappyWeight = 0.85f },
                new CaptureCase { Id = "expr_blink", BaseFovDeg = 28f, AzimuthDeg = 0f, ElevationDeg = 2f, DistanceScale = 0.54f, TargetYMode = "head", TargetYOffset = 0.02f, BlinkWeight = 1.0f },
                new CaptureCase { Id = "face_light_sweep_neg60", BaseFovDeg = 28f, AzimuthDeg = 0f, ElevationDeg = 2f, DistanceScale = 0.54f, TargetYMode = "head", TargetYOffset = 0.02f, KeyAzimuthOverride = -60f },
                new CaptureCase { Id = "face_light_sweep_pos60", BaseFovDeg = 28f, AzimuthDeg = 0f, ElevationDeg = 2f, DistanceScale = 0.54f, TargetYMode = "head", TargetYOffset = 0.02f, KeyAzimuthOverride = 60f },
            };

            var rt = new RenderTexture(Width, Height, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
            rt.antiAliasing = 4;
            cam.targetTexture = rt;
            var readTex = new Texture2D(Width, Height, TextureFormat.RGB24, false);

            var caseMetrics = new List<string>();
            int totalMeshes = vrm.GetComponentsInChildren<Renderer>(true).Length;
            int matCount = 0;
            int totalTris = 0;
            var uniqueMats = new HashSet<Material>();
            foreach (var r in vrm.GetComponentsInChildren<Renderer>(true))
            {
                foreach (var m in r.sharedMaterials)
                {
                    if (m != null) uniqueMats.Add(m);
                }
                if (r is SkinnedMeshRenderer smr && smr.sharedMesh != null) totalTris += smr.sharedMesh.triangles.Length / 3;
                else if (r is MeshRenderer && r.TryGetComponent<MeshFilter>(out var mf) && mf.sharedMesh != null) totalTris += mf.sharedMesh.triangles.Length / 3;
            }
            matCount = uniqueMats.Count;
            var shaderSummary = new HashSet<string>();
            foreach (var um in uniqueMats)
            {
                if (um.shader != null) shaderSummary.Add(um.shader.name);
            }
            Debug.Log($"[NeekoG6] Materials={matCount}, Renderers={totalMeshes}, Tris={totalTris}, Shaders=[{string.Join(", ", shaderSummary)}]");

            using var drawCallsRec = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Draw Calls Count");
            using var setPassRec = ProfilerRecorder.StartNew(ProfilerCategory.Render, "SetPass Calls Count");
            using var trisRec = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Triangles Count");

            double sumFrameMs = 0;
            for (int i = 0; i < cases.Count; i++)
            {
                CaptureCase c = cases[i];
                SetDirectionalFromAzEl(keyLight.transform, c.KeyAzimuthOverride ?? 32f, 32f, forwardSign, xSign);

                if (vrm.Runtime != null && vrm.Runtime.Expression != null)
                {
                    vrm.Runtime.Expression.SetWeight(ExpressionKey.CreateFromPreset(ExpressionPreset.happy), c.HappyWeight);
                    vrm.Runtime.Expression.SetWeight(ExpressionKey.CreateFromPreset(ExpressionPreset.blink), c.BlinkWeight);
                    vrm.Runtime.Process();
                }

                float targetY = ResolveTargetY(c.TargetYMode, c.TargetYOffset, modelHeight, headY);
                float dist = modelHeight * c.DistanceScale;
                float azRad = c.AzimuthDeg * Mathf.Deg2Rad;
                float elRad = c.ElevationDeg * Mathf.Deg2Rad;
                float cosEl = Mathf.Cos(elRad);
                Vector3 target = new Vector3(0f, targetY, 0f);
                Vector3 camPos = new Vector3(
                    xSign * dist * cosEl * Mathf.Sin(azRad),
                    targetY + dist * Mathf.Sin(elRad),
                    forwardSign * dist * cosEl * Mathf.Cos(azRad));

                cam.fieldOfView = c.BaseFovDeg;
                cam.transform.position = camPos;
                cam.transform.LookAt(target, Vector3.up);

                // Warm up 1 frame, then time render pass
                cam.Render();
                var sw = Stopwatch.StartNew();
                cam.Render();
                sw.Stop();
                double frameMs = sw.Elapsed.TotalMilliseconds;
                sumFrameMs += frameMs;

                RenderTexture prev = RenderTexture.active;
                RenderTexture.active = rt;
                readTex.ReadPixels(new Rect(0, 0, Width, Height), 0, 0);
                readTex.Apply();
                RenderTexture.active = prev;

                byte[] png = readTex.EncodeToPNG();
                string pngPath = Path.Combine(outDir, c.Id + ".png");
                File.WriteAllBytes(pngPath, png);

                long dcVal = drawCallsRec.Valid && drawCallsRec.LastValue > 0 ? drawCallsRec.LastValue : UnityStats.drawCalls;
                long spVal = setPassRec.Valid && setPassRec.LastValue > 0 ? setPassRec.LastValue : UnityStats.setPassCalls;
                long triVal = trisRec.Valid && trisRec.LastValue > 0 ? trisRec.LastValue : UnityStats.triangles;

                caseMetrics.Add(string.Format(
                    System.Globalization.CultureInfo.InvariantCulture,
                    "    {{\"id\":\"{0}\",\"frameMs\":{1:F3},\"bytes\":{2},\"drawCalls\":{3},\"setPassCalls\":{4},\"tris\":{5}}}",
                    c.Id, frameMs, png.Length, dcVal, spVal, triVal));
            }

            long allocBytes = Profiler.GetTotalAllocatedMemoryLong();
            long reservedBytes = Profiler.GetTotalReservedMemoryLong();

            var sb = new StringBuilder();
            sb.AppendLine("{");
            sb.AppendLine($"  \"unityVersion\": \"{Application.unityVersion}\",");
            sb.AppendLine($"  \"renderPipeline\": \"{(urpAsset != null ? urpAsset.GetType().Name : "Unknown")}\",");
            sb.AppendLine($"  \"vrmPath\": \"{vrmPath.Replace("\\", "\\\\")}\",");
            sb.AppendLine($"  \"width\": {Width},");
            sb.AppendLine($"  \"height\": {Height},");
            sb.AppendLine(string.Format(System.Globalization.CultureInfo.InvariantCulture, "  \"loadMs\": {0:F2},", loadSw.Elapsed.TotalMilliseconds));
            sb.AppendLine(string.Format(System.Globalization.CultureInfo.InvariantCulture, "  \"avgFrameMs\": {0:F3},", sumFrameMs / cases.Count));
            sb.AppendLine($"  \"rendererCount\": {totalMeshes},");
            sb.AppendLine($"  \"uniqueMaterials\": {matCount},");
            sb.AppendLine($"  \"modelTriangles\": {totalTris},");
            sb.AppendLine($"  \"allocatedMemoryMB\": {(allocBytes / (1024.0 * 1024.0)).ToString("F2", System.Globalization.CultureInfo.InvariantCulture)},");
            sb.AppendLine($"  \"reservedMemoryMB\": {(reservedBytes / (1024.0 * 1024.0)).ToString("F2", System.Globalization.CultureInfo.InvariantCulture)},");
            sb.AppendLine("  \"cases\": [");
            sb.AppendLine(string.Join(",\n", caseMetrics));
            sb.AppendLine("  ]");
            sb.AppendLine("}");

            string jsonPath = Path.Combine(outDir, "unity-metrics.json");
            File.WriteAllText(jsonPath, sb.ToString(), new UTF8Encoding(false));

            cam.targetTexture = null;
            UnityEngine.Object.DestroyImmediate(rt);
            UnityEngine.Object.DestroyImmediate(readTex);
            UnityEngine.Object.DestroyImmediate(profile);

            Debug.Log($"[NeekoG6] Completed {cases.Count} URP captures -> {outDir} (avgFrameMs={sumFrameMs / cases.Count:F2})");
        }

        private static Bounds ComputeRendererBounds(GameObject root)
        {
            var renderers = root.GetComponentsInChildren<Renderer>(true);
            Bounds b = new Bounds(root.transform.position, Vector3.zero);
            bool has = false;
            foreach (var r in renderers)
            {
                if (!has)
                {
                    b = r.bounds;
                    has = true;
                }
                else
                {
                    b.Encapsulate(r.bounds);
                }
            }
            return b;
        }

        private static float ResolveTargetY(string mode, float offset, float safeHeight, float safeHeadY)
        {
            switch (mode)
            {
                case "head":
                    return Mathf.Min(safeHeight, safeHeadY + offset);
                case "hair":
                    return Mathf.Min(safeHeight, safeHeadY + safeHeight * 0.035f + offset);
                case "eye":
                    return Mathf.Min(safeHeight, safeHeadY + offset);
                default:
                    return safeHeight * 0.54f + offset;
            }
        }

        private static void SetDirectionalFromAzEl(Transform lightTf, float azimuthDeg, float elevationDeg, float forwardSign, float xSign)
        {
            float azRad = azimuthDeg * Mathf.Deg2Rad;
            float elRad = elevationDeg * Mathf.Deg2Rad;
            float cosEl = Mathf.Cos(elRad);
            Vector3 fromTargetToLight = new Vector3(
                xSign * cosEl * Mathf.Sin(azRad),
                Mathf.Sin(elRad),
                forwardSign * cosEl * Mathf.Cos(azRad));
            lightTf.position = Vector3.up + fromTargetToLight * 3f;
            lightTf.rotation = Quaternion.LookRotation(-fromTargetToLight.normalized, Vector3.up);
        }
    }
}
