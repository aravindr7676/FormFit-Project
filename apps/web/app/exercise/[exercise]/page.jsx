"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { motion } from "framer-motion";
import { Dumbbell, Play, Square, Camera, Sparkles, Activity, Volume2, VolumeX, CheckCircle2, Maximize2, Minimize2 } from "lucide-react";
import useAuth from "@/hooks/useAuth";
import { getSocket, disconnectSocket } from "@/lib/socket";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import api from "@/lib/apiClient";
// MediaPipe Tasks Vision will be dynamically imported when starting session

const fade = (d = 0) => ({
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.45, delay: d } },
});

// Local date helpers
function toISODate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

// Speech synthesis helpers (no beeps)
function warmupTTS() {
  try {
    if (typeof window === 'undefined') return;
    const synth = window.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
    // Touch voices list; some browsers lazy-load voices
    const _ = synth.getVoices();
    // Optional: enqueue a silent utterance to unlock on iOS without sound
    const u = new SpeechSynthesisUtterance('');
    u.volume = 0;
    try { synth.speak(u); } catch {}
  } catch {}
}

export default function ExercisePage() {
  const params = useParams();
  const exerciseName = decodeURIComponent(params.exercise);
  const { user, ready } = useAuth({ requireAuth: false });
  const todayIso = useMemo(() => toISODate(new Date()), []);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(muted);
  useEffect(() => { mutedRef.current = muted; }, [muted]);
  const [exercise, setExercise] = useState(exerciseName);
  const [reps, setReps] = useState(0);
  const [score, setScore] = useState(0);
  const [feedback, setFeedback] = useState("Stand centered. Ensure good lighting.");
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [workoutId, setWorkoutId] = useState(null);
  const [mirror, setMirror] = useState(true);
  const [calib, setCalib] = useState(null);
  const [completed, setCompleted] = useState(false);
  const [feedbackSize, setFeedbackSize] = useState('md'); // 'sm' | 'md' | 'lg' | 'xl'
  const [dumbbellWeight, setDumbbellWeight] = useState(''); // weight in kg for Bicep Curl and Shoulder Press
  // Voice cues state/refs
  const lastCueAtRef = useRef(0);
  const lastCueTextRef = useRef("");
  const prevRepRef = useRef(0);
  const speakingRef = useRef(false);
  const voiceRef = useRef(null);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const rafRef = useRef(null);
  const vfcRef = useRef(null); // requestVideoFrameCallback id
  const streamRef = useRef(null);
  const startedAtRef = useRef(null);
  const lastPoseRef = useRef(null); // when model added
  const landmarkerRef = useRef(null);
  const visionRef = useRef(null);
  const creatingLandmarkerRef = useRef(null); // guard against double-creation in Strict Mode
  const lastVideoTimeRef = useRef(-1);
  const [loadingModel, setLoadingModel] = useState(false);
  const [debug] = useState(process.env.NODE_ENV !== "production");
  const [fps, setFps] = useState(0);
  const framesSinceRef = useRef(0);
  const lastFpsAtRef = useRef(0);
  const firstDetectLoggedRef = useRef(false);
  const firstTickLoggedRef = useRef(false);
  const [example, setExample] = useState({ loading: false, url: null, name: null, source: null });
  const [exercisesList, setExercisesList] = useState([]);
  const selectedExercise = useMemo(() => exercisesList.find((x) => x.name === exercise) || null, [exercisesList, exercise]);
  const [fullscreen, setFullscreen] = useState(null); // 'camera' | 'tutorial' | null

  // Helper functions
  const calculateCalories = (weightKg, reps) => {
    if (!weightKg || !reps) return 0;
    return Math.round(parseFloat(weightKg) * reps * 0.1);
  };

  const isDumbbellExercise = (exerciseName) => {
    const name = (exerciseName || '').toLowerCase();
    return name.includes('bicep') && name.includes('curl') || name.includes('shoulder') && name.includes('press');
  };

  // timer
  useEffect(() => {
    runningRef.current = running;
    if (!running) return;
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [running]);

  // Load saved calibration on mount
  useEffect(() => {
    try {
      const raw = typeof window !== "undefined" ? localStorage.getItem("calibration") : null;
      if (raw) {
        const c = JSON.parse(raw);
        setCalib(c);
        if (typeof c.mirror === "boolean") setMirror(c.mirror);
      }
    } catch {}
  }, []);

  // Load voice cue preference
  useEffect(() => {
    try {
      const v = localStorage.getItem('voice_cues_enabled');
      if (v !== null) setMuted(v !== 'true');
    } catch {}
  }, []);
  // Persist voice cue preference
  useEffect(() => {
    try { localStorage.setItem('voice_cues_enabled', (!muted).toString()); } catch {}
  }, [muted]);

  // Stop voice immediately when muted
  useEffect(() => {
    if (muted && typeof window !== 'undefined') {
      try {
        window.speechSynthesis.cancel();
        speakingRef.current = false;
      } catch (err) {
        console.warn('Failed to cancel speech:', err);
      }
    }
  }, [muted]);

  // Load a calm voice for TTS cues
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const synth = window.speechSynthesis;
    if (!synth) return;
    const pick = () => {
      try {
        const voices = synth.getVoices() || [];
        // Prefer natural, neutral voices when available
        const prefer = [
          'Google US English', 'Samantha', 'Victoria', 'Daniel', 'Serena', 'Alex', 'Moira', 'Karen'
        ];
        const byName = (name) => voices.find(v => (v?.name || '').includes(name));
        for (const name of prefer) {
          const v = byName(name);
          if (v) { voiceRef.current = v; return; }
        }
        // Fallback to first English voice
        voiceRef.current = voices.find(v => (v?.lang || '').startsWith('en')) || null;
      } catch {}
    };
    pick();
    synth.addEventListener('voiceschanged', pick);
    return () => synth.removeEventListener('voiceschanged', pick);
  }, []);

  // Load and persist feedback text size
  useEffect(() => {
    try {
      const s = localStorage.getItem('feedback_text_size');
      if (s) setFeedbackSize(s);
    } catch {}
  }, []);
  useEffect(() => {
    try { localStorage.setItem('feedback_text_size', feedbackSize); } catch {}
  }, [feedbackSize]);

  // cleanup on unmount
  useEffect(() => () => stopEverything(), []);

  // Fetch exercises from API; fallback to static list if unavailable
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { data } = await api.get("/exercises", { params: { limit: 100 } });
        const items = Array.isArray(data?.data) ? data.data : [];
        if (!active) return;
        setExercisesList(items);
        if (items.length && !items.find((e) => e.name === exercise)) {
          setExercise(items[0].name);
        }
      } catch (e) {
        if (!active) return;
        setExercisesList([]);
      }
    })();
    return () => { active = false; };
  }, []);

  // Fetch example video for current exercise
  useEffect(() => {
    let active = true;
    (async () => {
      if (!ready || !exercise) return;
      // Skip example fetch for duration/manual cardio-like items or unknown exercises
      const norm = normalizeExerciseName(exercise);
      const isManual = norm.manual || false; // Individual exercises are not duration-based
      const inLibrary = exercisesList.some((x) => x.name === norm.canonical);
      if (isManual || !inLibrary) {
        if (!active) return;
        setExample({ loading: false, url: null, name: exercise, source: null });
        return;
      }
      try {
        setExample((e) => ({ ...e, loading: true }));
        const { data } = await api.get(`/exercises/example`, { params: { name: norm.canonical } });
        if (!active) return;
        let videoUrl = data?.videoUrl || null;
        // Override for Bicep Curl to use the working Google Drive link
        if (norm.canonical === 'Bicep Curl') {
          videoUrl = 'https://drive.google.com/file/d/1jFU_26fUM1ZFSa_o4GQFPLbS51cfYede/preview';
        }
        // Override for Jumping Jack to use the working Google Drive link
        if (norm.canonical === 'Jumping Jack') {
          videoUrl = 'https://drive.google.com/file/d/1Pw72OsBWQ2_31YNujX-Xuaa21AORtxab/preview';
        }
        // Override for Lunge to use the working Google Drive link
        if (norm.canonical === 'Lunge') {
          videoUrl = 'https://drive.google.com/file/d/1RpTr_Y7Ut8bHZAJufsGEs1yUEKhEuazl/preview';
        }
        // Override for Push-up to use the working Google Drive link
        if (norm.canonical === 'Push-up') {
          videoUrl = 'https://drive.google.com/file/d/1jROUtjlzh1g4av1himXhq0DfC3f0FxWu/preview';
        }
        // Override for Squat to use the working Google Drive link
        if (norm.canonical === 'Squat') {
          videoUrl = 'https://drive.google.com/file/d/1q1d6bDnwlrJEBv-MxcokrvA58USuL11U/preview';
        }
        setExample({ loading: false, url: videoUrl, name: data?.name || norm.canonical, source: data?.source || null });
      } catch (e) {
        if (!active) return;
        setExample({ loading: false, url: null, name: norm.canonical, source: null });
      }
    })();
    return () => { active = false; };
  }, [exercise, ready, exercisesList]);

  // Optional: warm up the pose model to reduce start delay
  useEffect(() => {
    (async () => {
      try {
        setLoadingModel(true);
        await ensurePoseLandmarker();
      } catch (e) {
        // ignore prefetch errors; will retry on start
      } finally {
        setLoadingModel(false);
      }
    })();
  }, []);

  if (!ready) return null;

  async function startSession(opts = {}) {
    setError("");
    try {
      // If voice preference not set, default to enabled once the user interacts
      try {
        const stored = localStorage.getItem('voice_cues_enabled');
        if (stored === null) setMuted(false);
      } catch {}
      // 1) Ensure we have an active workoutId
      if (!workoutId) {
        const { data } = await api.post("/workouts/start", {
          plannedExercises: [exercise],
        });

        const newWorkoutId = data.workoutId;
        if (!newWorkoutId) {
          throw new Error("API did not return a workout ID.");
        }
        setWorkoutId(newWorkoutId);
      }

      // 2) Get camera access with constraints from calibration if available
      const c = calib || {};
      const constraints = {
        video: {
          deviceId: c.deviceId ? { ideal: c.deviceId } : undefined,
          facingMode: "user",
          width: c.width ? { ideal: c.width } : { ideal: 1280 },
          height: c.height ? { ideal: c.height } : { ideal: 720 },
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      };
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        // Fallback to default if constraints fail
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      }
      streamRef.current = stream;
      let video = videoRef.current;
      if (!video) {
        // Wait one frame to ensure ref is bound
        await new Promise((r) => requestAnimationFrame(r));
        video = videoRef.current;
        if (!video) throw new Error('Camera not ready – please try again.');
      }
      video.srcObject = stream;

      // Wait until we have data to render
      if (video.readyState >= 2) {
        // HAVE_CURRENT_DATA
      } else {
        await new Promise((resolve) => {
          const onCanPlay = () => {
            video.removeEventListener("canplay", onCanPlay);
            resolve();
          };
          video.addEventListener("canplay", onCanPlay, { once: true });
        });
      }

      await video.play();

      // 3) Initialize canvas size to match displayed size
      const canvas = canvasRef.current;
      const cw = canvas.clientWidth || 1280;
      const ch = canvas.clientHeight || Math.round((cw * 9) / 16);
      canvas.width = cw;
      canvas.height = ch;
      if (debug) {
        console.info("camera ready", {
          hasVFC: typeof video.requestVideoFrameCallback === "function",
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
          canvasWidth: canvas.width,
          canvasHeight: canvas.height,
        });
      }

      // 4) Socket setup
      const socket = getSocket();
      socket.off("feedback:new");
      socket.off("session:ready");
      socket.off("error");
      socket.on("feedback:new", (payload) => {
        if (debug) console.debug("socket feedback:new", payload);
        if (typeof payload?.repCount === "number") setReps(payload.repCount);
        if (payload?.feedback) setFeedback(payload.feedback);
        if (typeof payload?.score === "number") setScore(payload.score);
        try { maybeSpeakCue(payload); } catch {}
      });
      socket.on("session:ready", () => {
        if (debug) console.debug("socket session:ready");
        setFeedback("Session ready. Begin your movement.");
        try { speakIfAllowed("Session ready. Begin your movement.", { priority: true }); } catch {}
      });
      socket.on("error", (e) => {
        console.error("Socket error", e);
        setError(e?.message || "Real-time analysis error");
      });

      // Signal backend which exercise we are doing (normalize name)
      const norm = normalizeExerciseName(exercise);
      if (!norm.manual) {
        if (debug) console.debug("socket emit session:start", { exercise: norm.canonical, userId: user?._id });
        socket.emit("session:start", { exercise: norm.canonical, userId: user?._id });
      }
      // Reset live counters for the new exercise session on client
      setReps(0);
      setScore(0);

      // 5) Load MediaPipe Pose landmarker if not already
      await ensurePoseLandmarker();
      if (debug) console.info("pose landmarker ready");

      // 5b) Warm up TTS on user gesture (no beeps)
      warmupTTS();

      // 6) Start draw loop (prefer requestVideoFrameCallback when available)
      if (!startedAtRef.current) startedAtRef.current = Date.now();
      setSeconds(0);
      setRunning(true);
      startDrawing();
      if (debug) console.info("drawing loop started");
    } catch (e) {
      console.error(e);
      setError(e.message || "Could not start session. Check camera permissions.");
      stopEverything();
    }
  }

  // Voice cue helpers - moved inside component to access muted state
  const speakIfAllowed = (text, opts = {}) => {
    // Always check current muted state to ensure real-time muting
    if (mutedRef.current) {
      console.log('Voice cues muted, skipping:', text);
      return;
    }
    if (!text || typeof window === 'undefined') return;
    const synth = window.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
      // No TTS available; skip audio (no beeps)
      return;
    }

    const now = Date.now();
    const minGap = opts.priority ? 900 : 1500; // slightly less chatty
    if (!opts.priority && now - lastCueAtRef.current < minGap) return;
    if (lastCueTextRef.current === text && now - lastCueAtRef.current < 4000) return; // lighter de-dupe

    // Only interrupt current speech for priority cues
    if (speakingRef.current && !opts.priority) return;
    if (opts.priority) {
      try {
        synth.cancel();
        speakingRef.current = false;
      } catch {}
    }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.voice = voiceRef.current || null;
    u.rate = 0.95;
    u.pitch = 1.0;
    u.volume = 0.85;
    speakingRef.current = true;
    u.onend = () => { speakingRef.current = false; };
    lastCueTextRef.current = text;
    lastCueAtRef.current = now;
    try {
      synth.speak(u);
      console.log('Speaking:', text);
    } catch (e) {
      // If TTS fails, do nothing (no beeps)
    }
  };

  function maybeSpeakCue(payload) {
    if (!payload) return;
    if (!runningRef.current) return;
    const rc = typeof payload.repCount === 'number' ? payload.repCount : reps;
    const fb = (payload.feedback || '').trim();
    const sc = typeof payload.score === 'number' ? payload.score : score;
    // Positive cue on rep increment (reduce frequency)
    if (rc > (prevRepRef.current || 0)) {
      prevRepRef.current = rc;
      // Announce every 5 reps only to reduce chatter
      if (rc % 5 === 0) {
        speakIfAllowed(`${rc} reps`, { category: 'pos' });
        return;
      }
      return;
    }
    prevRepRef.current = rc;

    if (!fb) {
      // fallback by score thresholds
      if (sc >= 90) speakIfAllowed("Perfect posture", { category: 'pos' });
      else if (sc <= 60) { speakIfAllowed("Adjust your form", { category: 'error' }); }
      return;
    }
    // Normalize and gate repeated error cues
    const t = fb.toLowerCase();
    // Map certain keywords to concise cues
    const mappings = [
      { k: ['back', 'straight'], m: 'Keep your back straight' },
      { k: ['lower', 'depth'], m: 'Go lower' },
      { k: ['knees', 'inward', 'valgus'], m: 'Keep knees tracking over toes' },
      { k: ['core', 'brace'], m: 'Engage your core' },
      { k: ['hips', 'hinge'], m: 'Hinge at the hips' },
      { k: ['shoulders', 'retract'], m: 'Pull your shoulders back' },
      { k: ['elbows', 'tuck'], m: 'Tuck your elbows' },
      { k: ['pace', 'faster', 'slower'], m: 'Control the pace' },
    ];
    let cue = null;
    for (const map of mappings) {
      if (map.k.every((kw) => t.includes(kw))) { cue = map.m; break; }
    }
    if (!cue) {
      // If feedback looks positive, reflect it; else relay as-is briefly
      const pos = /(good|great|nice|perfect|excellent)/i.test(fb);
      cue = pos ? 'Great form' : fb;
    }
    // Gate error cues by type to once per 10s
    const key = cue.toLowerCase();
    if (!maybeSpeakCue._lastByKey) maybeSpeakCue._lastByKey = new Map();
    const lastAt = maybeSpeakCue._lastByKey.get(key) || 0;
    if (Date.now() - lastAt < 10000) return;
    maybeSpeakCue._lastByKey.set(key, Date.now());
    const prio = /keep|tuck|hinge|lower|core|straight/.test(key);
    speakIfAllowed(cue, { priority: prio, category: prio ? 'error' : 'info' });
  }

  async function endSession() {
    if (!workoutId) return;

    try {
      const durationSec = Math.round((Date.now() - (startedAtRef.current || Date.now())) / 1000);
      // Build exercises payload
      const payloadExercises = [{ name: exercise, reps, sets: 1, formScore: score }];

      // Call the API to finalize the workout
      await api.post(`/workouts/${workoutId}/end`, { exercises: payloadExercises });

    } catch (err) {
      console.error("Failed to end session:", err);
    } finally {
      stopEverything();
      setWorkoutId(null);
      setCompleted(true);
    }
  }

  function stopEverything() {
    setRunning(false);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (vfcRef.current && videoRef.current && videoRef.current.cancelVideoFrameCallback) {
      try { videoRef.current.cancelVideoFrameCallback(vfcRef.current); } catch {}
    }
    // Close landmarker to free WebGL/wasm resources
    if (landmarkerRef.current && landmarkerRef.current.close) {
      try { landmarkerRef.current.close(); } catch {}
    }
    landmarkerRef.current = null;
    lastPoseRef.current = null;
    lastVideoTimeRef.current = -1;
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.srcObject = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    // don't fully disconnect socket; keep it for app lifetime
  }

  // --- Day progress persistence (survives endSession) ---
  function dayProgressKey(day, iso) {
    return `workout_day_progress_v1_${(day||'').toLowerCase()}_${iso}`;
  }

  function startDrawing() {
    const video = videoRef.current;
    if (!video) return;
    const hasVFC = typeof video.requestVideoFrameCallback === "function";
    if (hasVFC) {
      const tick = (now /* DOMHighResTimeStamp */, metadata) => {
        // Always reschedule next frame to avoid race with setState
        vfcRef.current = video.requestVideoFrameCallback(tick);
        if (!runningRef.current) return;
        if (debug && !firstTickLoggedRef.current) {
          firstTickLoggedRef.current = true;
          console.info("VFC tick firing");
        }
        // Prefer mediaTime from VFC metadata for pose timestamp
        const ts = metadata && typeof metadata.mediaTime === 'number' ? metadata.mediaTime * 1000 : now;
        drawFrame(ts);
      };
      vfcRef.current = video.requestVideoFrameCallback(tick);
    } else {
      const tick = (now) => {
        rafRef.current = requestAnimationFrame(tick);
        if (!runningRef.current) return;
        if (debug && !firstTickLoggedRef.current) {
          firstTickLoggedRef.current = true;
          console.info("RAF tick firing");
        }
        drawFrame(now || performance.now());
      };
      rafRef.current = requestAnimationFrame(tick);
    }
  }

  // Draw only the overlay; video is rendered directly underneath
  function drawFrame(nowInMs) {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    const ctx = canvas.getContext("2d");
    // Keep canvas resolution in sync with displayed size
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (cw && ch && (canvas.width !== cw || canvas.height !== ch)) {
      canvas.width = cw;
      canvas.height = ch;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Run pose detection for current frame and emit landmarks
    tryDetectAndEmit(video, nowInMs);

    // 2) Draw overlay - grid + bounding "training" region
    drawOverlay(ctx, canvas);

    // 3) If you had model results, draw them:
    const pose = lastPoseRef.current; drawPose(ctx, pose, canvas);

    // 4) Placeholder: emit a dummy pose heartbeat every ~10 frames
    // Replace this with real MediaPipe/MoveNet keypoints later.
    // (Removed; now streaming real landmarks)
    // FPS meter (debug)
    if (debug) {
      const now = performance.now();
      if (!lastFpsAtRef.current) lastFpsAtRef.current = now;
      framesSinceRef.current += 1;
      if (now - lastFpsAtRef.current >= 1000) {
        setFps(framesSinceRef.current);
        framesSinceRef.current = 0;
        lastFpsAtRef.current = now;
      }
    }
  }

  function emitPoseUpdate(poseLandmarks) {
    try {
      const socket = getSocket();
      socket.emit("pose:update", { userId: user?._id, exercise, poseLandmarks });
    } catch {}
  }

  async function ensurePoseLandmarker() {
    if (landmarkerRef.current) return;
    if (creatingLandmarkerRef.current) {
      // If another call is already creating the landmarker, await it
      await creatingLandmarkerRef.current;
      return;
    }

    const { FilesetResolver, PoseLandmarker } = await import("@mediapipe/tasks-vision");
    // Load wasm files from CDN; model from CDN as well
    const wasmLoaderPath = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.12/wasm";
    const modelAssetPath = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task";

    const create = async () => {
      // Initialize resolver once
      if (!visionRef.current) {
        visionRef.current = await FilesetResolver.forVisionTasks(wasmLoaderPath);
      }
      try {
        landmarkerRef.current = await PoseLandmarker.createFromOptions(visionRef.current, {
          baseOptions: { modelAssetPath, delegate: "GPU" },
          runningMode: "VIDEO",
          numPoses: 1,
          minPoseDetectionConfidence: 0.35,
          minPoseTrackingConfidence: 0.35,
          minPosePresenceConfidence: 0.35,
        });
      } catch (e) {
        // Fallback to CPU if GPU delegate fails
        landmarkerRef.current = await PoseLandmarker.createFromOptions(visionRef.current, {
          baseOptions: { modelAssetPath, delegate: "CPU" },
          runningMode: "VIDEO",
          numPoses: 1,
          minPoseDetectionConfidence: 0.35,
          minPoseTrackingConfidence: 0.35,
          minPosePresenceConfidence: 0.35,
        });
      }
    };

    creatingLandmarkerRef.current = create();
    try {
      await creatingLandmarkerRef.current;
    } finally {
      creatingLandmarkerRef.current = null;
    }
  }

  function tryDetectAndEmit(video, nowInMs) {
    const landmarker = landmarkerRef.current;
    if (!landmarker) return;
    // Ensure the video element is fully ready
    if (!video.videoWidth || !video.videoHeight) return;
    // Detect using given timestamp, avoiding duplicate detection on same mediaTime when available
    const t = video.currentTime;
    if (t === lastVideoTimeRef.current) {
      // still run detect to keep results fresh, but note that mediaTime hasn't advanced
    } else {
      lastVideoTimeRef.current = t;
    }
    // Use a monotonic timestamp; tasks-vision expects an increasing ms clock
    const timestampMs = typeof nowInMs === "number" ? nowInMs : performance.now();
    let res;
    try {
      res = landmarker.detectForVideo(video, timestampMs);
    } catch (err) {
      console.error("detectForVideo error", err);
      return;
    }
    const arr = (res && (res.landmarks || res.poseLandmarks)) || [];
    if (arr && arr.length > 0) {
      const lm = arr[0];
      lastPoseRef.current = lm;
      emitPoseUpdate(lm);
      if (debug && !firstDetectLoggedRef.current) {
        firstDetectLoggedRef.current = true;
        try {
          // Log first detection sample for quick sanity check
          // Expect 33 keypoints, show a couple
          // eslint-disable-next-line no-console
          console.info("Pose detected:", { count: lm?.length, sample: lm?.slice(0, 2) });
        } catch {}
      }
    }
  }

  function drawPose(ctx, landmarks, canvas) {
    if (!landmarks || !landmarks.length) return;
    const w = canvas.width, h = canvas.height;
    // Account for object-cover scaling of the underlying video
    const video = videoRef.current;
    const vw = video?.videoWidth || w;
    const vh = video?.videoHeight || h;
    const scale = Math.max(w / vw, h / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const ox = (w - dw) / 2;
    const oy = (h - dh) / 2;
    ctx.save();
    // draw connections (simple)
    const C = [
      [11, 13],[13, 15], // left arm
      [12, 14],[14, 16], // right arm
      [11, 12],          // shoulders
      [23, 24],          // hips
      [11, 23],[12, 24], // torso
      [23, 25],[25, 27], // left leg
      [24, 26],[26, 28], // right leg
    ];
    ctx.strokeStyle = "rgba(59,130,246,0.9)"; // blue
    ctx.lineWidth = 2;
    for (const [a,b] of C) {
      const pa = landmarks[a];
      const pb = landmarks[b];
      if (!pa || !pb) continue;
      ctx.beginPath();
      ctx.moveTo(ox + pa.x * dw, oy + pa.y * dh);
      ctx.lineTo(ox + pb.x * dw, oy + pb.y * dh);
      ctx.stroke();
    }
    // draw keypoints
    ctx.fillStyle = "rgba(16,185,129,0.95)"; // emerald
    for (const p of landmarks) {
      ctx.beginPath();
      ctx.arc(ox + p.x * dw, oy + p.y * dh, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawOverlay(ctx, canvas) {
    const w = canvas.width, h = canvas.height;

    // subtle vignette
    const grad = ctx.createRadialGradient(w/2, h/2, Math.min(w,h)/4, w/2, h/2, Math.max(w,h)/1.1);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.25)");
    ctx.fillStyle = grad;
    ctx.fillRect(0,0,w,h);

    // training region (center box)
    const boxW = Math.floor(w * 0.6);
    const boxH = Math.floor(h * 0.7);
    const x = Math.floor((w - boxW) / 2);
    const y = Math.floor((h - boxH) / 2);
    ctx.strokeStyle = "rgba(59,130,246,0.8)"; // blue
    ctx.lineWidth = 3;
    roundedRect(ctx, x, y, boxW, boxH, 16);
    ctx.stroke();

    // corner accents
    ctx.strokeStyle = "rgba(34,197,94,0.9)"; // green
    ctx.lineWidth = 5;
    const L = 26;
    // tl
    ctx.beginPath(); ctx.moveTo(x, y+L); ctx.lineTo(x, y); ctx.lineTo(x+L, y); ctx.stroke();
    // tr
    ctx.beginPath(); ctx.moveTo(x+boxW-L, y); ctx.lineTo(x+boxW, y); ctx.lineTo(x+boxW, y+L); ctx.stroke();
    // bl
    ctx.beginPath(); ctx.moveTo(x, y+boxH-L); ctx.lineTo(x, y+boxH); ctx.lineTo(x+L, y+boxH); ctx.stroke();
    // br
    ctx.beginPath(); ctx.moveTo(x+boxW-L, y+boxH); ctx.lineTo(x+boxW, y+boxH); ctx.lineTo(x+boxW, y+boxH-L); ctx.stroke();

    // session HUD
    //const pad = 10;
    //ctx.fillStyle = "rgba(0,0,0,0.5)";
    //ctx.fillRect(pad, pad, 210, 84);
    //ctx.fillStyle = "#E5E7EB";
    //ctx.font = "12px ui-sans-serif, system-ui, -apple-system, Segoe UI";
    //ctx.fillText(`Exercise: ${exercise}`, pad+10, pad+24);
    //ctx.fillText(`Reps: ${reps}   Score: ${score}`, pad+10, pad+42);
    //ctx.fillText(`Time: ${formatTime(seconds)}`, pad+10, pad+60);
  }

  function roundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x+r, y);
    ctx.lineTo(x+w-r, y);
    ctx.quadraticCurveTo(x+w, y, x+w, y+r);
    ctx.lineTo(x+w, y+h-r);
    ctx.quadraticCurveTo(x+w, y+h, x+w-r, y+h);
    ctx.lineTo(x+r, y+h);
    ctx.quadraticCurveTo(x, y+h, x, y+h-r);
    ctx.lineTo(x, y+r);
    ctx.quadraticCurveTo(x, y, x+r, y);
    ctx.closePath();
  }

  function formatTime(s) {
    const m = Math.floor(s / 60), ss = s % 60;
    return `${String(m).padStart(2,"0")}:${String(ss).padStart(2,"0")}`;
  }

  // Normalize plan/freeform names to library canonicals + manual flag for cardio/duration
  function normalizeExerciseName(name) {
    const n = String(name || '').trim();
    const lower = n.toLowerCase();
    const duration = /(\bmin\b|\bmins\b|\bminutes\b|\bsec\b|\bsecs\b|\bseconds\b|\bzone\s*2\b|walk|jog|run|bike|cycling|cardio|row)/i.test(lower);
    // Common plural/synonym mappings
    const map = new Map([
      ['push-ups','Push-up'],
      ['push up','Push-up'],
      ['pushups','Push-up'],
      ['squats','Squat'],
      ['lunges','Lunge'],
      ['bicep curls','Bicep Curl'],
      ['tricep dips','Tricep Dip'],
      ['mountain climbers','Mountain Climber'],
      ['jumping jacks','Jumping Jack'],
      ['jumping jack','Jumping Jack'],
      ['shoulder press','Shoulder Press'],
    ]);
    const canonical = map.get(lower) || n;
    return { canonical, manual: duration };
  }

  function toYouTubeEmbed(url) {
    try {
      const u = new URL(url);
      if (u.hostname.includes('youtu.be')) {
        return `https://www.youtube.com/embed/${u.pathname.slice(1)}`;
      }
      if (u.hostname.includes('youtube.com')) {
        const id = u.searchParams.get('v');
        if (id) return `https://www.youtube.com/embed/${id}`;
        // handle shorts or embed forms
        const parts = u.pathname.split('/').filter(Boolean);
        if (parts[0] === 'shorts' && parts[1]) return `https://www.youtube.com/embed/${parts[1]}`;
      }
      return url;
    } catch {
      return url;
    }
  }

  function toVimeoEmbed(url) {
    try {
      const u = new URL(url);
      if (u.hostname.includes('vimeo.com')) {
        const parts = u.pathname.split('/').filter(Boolean);
        const id = parts.find((p) => /^\d+$/.test(p));
        if (id) return `https://player.vimeo.com/video/${id}`;
      }
      return null;
    } catch {
      return null;
    }
  }

  function isDirectVideo(url) {
    return /(\.mp4|\.webm|\.ogg)(\?.*)?$/i.test(url);
  }

  function renderEmbeddedVideo(url) {
    if (/youtube\.com|youtu\.be/.test(url)) {
      const src = toYouTubeEmbed(url);
      return (
        <div className="aspect-video w-full overflow-hidden rounded-2xl border border-white/10">
          <iframe
            src={src}
            title="Exercise Example"
            className="w-full h-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
          />
        </div>
      );
    }
    const vimeo = toVimeoEmbed(url);
    if (vimeo) {
      return (
        <div className="aspect-video w-full overflow-hidden rounded-2xl border border-white/10">
          <iframe
            src={vimeo}
            title="Exercise Example"
            className="w-full h-full"
            allow="autoplay; fullscreen; picture-in-picture"
            allowFullScreen
          />
        </div>
      );
    }
    if (isDirectVideo(url)) {
      return (
        <video src={url} controls className="w-full rounded-2xl border border-white/10" preload="metadata" />
      );
    }
    return (
      <div className="aspect-video w-full overflow-hidden rounded-2xl border border-white/10">
        <iframe
          src={url}
          title="Exercise Example"
          className="w-full h-full"
          sandbox="allow-scripts allow-same-origin allow-popups"
        />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{exerciseName}</h1>
          <p className="text-sm text-brand-muted">Individual exercise session with real-time coaching.</p>
        </div>
        {/* Logout is available in the global NavBar */}
      </div>

      {completed && (
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 flex items-center justify-between">
          <div className="text-sm">
            <span className="text-brand-text font-medium">Exercise Complete!</span>
            <span className="text-brand-muted ml-2">Great job on your {exerciseName} session.</span>
          </div>
          <div className="flex gap-2">
            <Button onClick={() => window.history.back()} variant="secondary">Back to Dashboard</Button>
            <Button onClick={() => { setCompleted(false); setReps(0); setScore(0); setSeconds(0); }}>Do Another Set</Button>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-6">
        {/* Camera panel */}
        <motion.div {...fade(0)} className="lg:col-span-2">
          <Card title="Live Camera" className="p-3 md:p-4">
            <div className={`${fullscreen === 'camera' ? 'fixed inset-0 z-50 p-4 bg-black/90' : ''}`}>
              <div className={`${fullscreen === 'camera' ? 'relative w-full h-full' : 'relative aspect-video'} overflow-hidden rounded-2xl border border-white/10 bg-black`} style={fullscreen === 'camera' ? {minHeight: 'calc(100vh - 5rem)'} : undefined}>
              {/* Visible video background; canvas overlays for guides/HUD */}
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="absolute inset-0 w-full h-full object-cover"
                style={{ transform: mirror ? "scaleX(-1)" : "none" }}
              />

              {/* Canvas draws only overlay; mirrors with video */}
              <canvas
                ref={canvasRef}
                className="absolute inset-0 w-full h-full block pointer-events-none"
                style={{ transform: mirror ? "scaleX(-1)" : "none" }}
              />

              {/* Session stats overlay */}
              {running && (
                <div className="absolute top-3 left-3 bg-black/60 rounded-xl p-3 text-white text-sm space-y-1">
                  <div className="flex justify-between gap-4">
                    <span>Time:</span>
                    <span className="font-mono">{formatTime(seconds)}</span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span>Reps:</span>
                    <span className="font-mono">{reps}</span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span>Score:</span>
                    <span className="font-mono">{score}%</span>
                  </div>
                </div>
              )}

              {/* Top-right HUD buttons */}
              <div className="absolute top-3 right-3 flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setMuted((m) => !m)}
                  title={muted ? "Unmute cues" : "Mute cues"}
                >
                  {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </Button>
                <Button variant="secondary" size="sm" title="Fullscreen Video" onClick={() => {
                  const videoContainer = videoRef.current?.parentElement;
                  if (videoContainer && videoContainer.requestFullscreen) {
                    videoContainer.requestFullscreen().then(() => {
                      // Optional: add exit button handling
                    }).catch(err => {
                      console.log('Failed to enter fullscreen:', err);
                    });
                  }
                }}>
                  <Maximize2 className="h-4 w-4"/>
                </Button>
              </div>

              {/* Center watermark */}
              {!running && (
                <div className="absolute inset-0 grid place-items-center">
                      <div className="flex items-center gap-2 text-brand-muted">
                        <Sparkles className="h-5 w-5" />
                        <span>Click Start to begin {exerciseName}</span>
                  </div>
                </div>
              )}

              {/* Prominent feedback text overlay */}
              {feedback && (
                <div className="absolute left-1/2 -translate-x-1/2 top-4 z-10 max-w-[88%] pointer-events-none">
                  <div className={`px-4 py-2 rounded-2xl bg-black/60 text-white font-bold text-center shadow-lg ${feedbackTextSizeClass(feedbackSize)}`} style={{textShadow: '0 1px 2px rgba(0,0,0,0.7)'}}>
                    {feedback}
                  </div>
                </div>
              )}

          {/* Debug HUD */}
          {debug && (
            <div className="absolute bottom-3 right-3 text-xs bg-black/60 rounded-md px-2 py-1 text-emerald-200">
              <span>FPS: {fps}</span>
              {lastPoseRef.current ? <span className="ml-2">LM: ✓</span> : <span className="ml-2">LM: …</span>}
            </div>
          )}
            </div>
          </div>
        </Card>
      </motion.div>

        {/* Controls / session info */}
        <motion.div {...fade(0.05)} className="lg:col-span-1">
          <Card title="Controls" subtitle={`Focus on ${exerciseName}`} className="p-6 space-y-4">
            {/* Session metrics displayed above controls when running */}
            {running && (
              <div className="grid grid-cols-3 gap-3 mb-4">
                <div className="card-glass p-3 text-center">
                  <p className="text-xs text-brand-muted">Time</p>
                  <p className="text-lg font-semibold">{formatTime(seconds)}</p>
                </div>
                <div className="card-glass p-3 text-center">
                  <p className="text-xs text-brand-muted">Reps</p>
                  <p className="text-lg font-semibold">{reps}</p>
                </div>
                <div className="card-glass p-3 text-center">
                  <p className="text-xs text-brand-muted">Score</p>
                  <p className="text-lg font-semibold">{score}</p>
                </div>
              </div>
            )}

            {/* Settings: feedback text size */}
            <div className="grid grid-cols-2 gap-2 items-center">
  <label className="text-sm font-medium">Feedback text size</label>
  <select
    className="w-full rounded-2xl border border-white/10 bg-white/10 hover:bg-white/20 text-white placeholder:text-gray-300 px-3 py-2 mt-1 focus:outline-none focus:ring-2 focus:ring-white/30"
    value={feedbackSize}
    onChange={(e) => setFeedbackSize(e.target.value)}
    disabled={running}
  >
    <option
      value="sm"
      className="bg-gray-900 text-white hover:bg-gray-800"
      style={{ backgroundColor: "#1f2937", color: "#fff" }}
    >
      Small
    </option>
    <option
      value="md"
      className="bg-gray-900 text-white hover:bg-gray-800"
      style={{ backgroundColor: "#1f2937", color: "#fff" }}
    >
      Medium
    </option>
    <option
      value="lg"
      className="bg-gray-900 text-white hover:bg-gray-800"
      style={{ backgroundColor: "#1f2937", color: "#fff" }}
    >
      Large
    </option>
    <option
      value="xl"
      className="bg-gray-900 text-white hover:bg-gray-800"
      style={{ backgroundColor: "#1f2937", color: "#fff" }}
    >
      Huge
    </option>
  </select>
</div>


            {selectedExercise && (
              <div className="mt-2 text-xs text-brand-muted">
                <div className="flex flex-wrap gap-2">
                  <span className="inline-flex items-center rounded-full border border-white/10 bg-white/5 px-2 py-0.5">
                    <span className="opacity-70">Difficulty:</span>
                    <span className="ml-1 text-brand-text">{selectedExercise.difficulty || "—"}</span>
                  </span>
                  {Array.isArray(selectedExercise.musclesTargeted) && selectedExercise.musclesTargeted.slice(0,2).map((m) => (
                    <span key={m} className="inline-flex items-center rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-brand-text">{m}</span>
                  ))}
                  {Array.isArray(selectedExercise.musclesTargeted) && selectedExercise.musclesTargeted.length > 2 && (
                    <span className="inline-flex items-center rounded-full border border-white/10 bg-white/5 px-2 py-0.5">+{selectedExercise.musclesTargeted.length - 2} more</span>
                  )}
                </div>
              </div>
            )}

            {/* Dumbbell weight input for Bicep Curl and Shoulder Press */}
            {isDumbbellExercise(exercise) && (
              <div className="mt-3 space-y-2">
                <div className="flex items-center gap-2">
                  <Dumbbell className="h-4 w-4 text-emerald-400" />
                  <label className="text-sm font-medium">Enter Dumbbell Weight (kg)</label>
                </div>
                <Input
                  type="number"
                  placeholder="e.g. 5"
                  value={dumbbellWeight}
                  onChange={(e) => setDumbbellWeight(e.target.value)}
                  min="0"
                  step="0.5"
                  className="w-full"
                />
                {dumbbellWeight && reps > 0 && (
                  <div className="text-sm text-brand-text font-medium">
                    Calories Burned: {calculateCalories(dumbbellWeight, reps)}
                  </div>
                )}
              </div>
            )}

            {/* Inline example video for current exercise */}
            <div className="mt-3 rounded-2xl border border-white/10 bg-white/5 p-3">
              <p className="text-xs text-brand-muted mb-2 flex items-center justify-between">
                <span>Example: <span className="text-brand-text">{example.name || exerciseName}</span></span>
                <Button variant="secondary" size="sm" onClick={() => setFullscreen(fs => fs === 'tutorial' ? null : 'tutorial')}>
                  {fullscreen === 'tutorial' ? <><Minimize2 className="h-4 w-4 mr-1"/>Exit Fullscreen</> : <><Maximize2 className="h-4 w-4 mr-1"/>Fullscreen</>}
                </Button>
              </p>
              {example.loading ? (
                <p className="text-xs text-brand-muted">Loading example…</p>
              ) : example.url ? (
                <div>
                  {renderEmbeddedVideo(example.url)}
                  {example.source && <p className="mt-2 text-[11px] text-brand-muted">Source: {example.source}</p>}
                </div>
              ) : (
                <p className="text-xs text-brand-muted">No example found. Check Tutorials.</p>
              )}
            </div>



            {/* Start/End */}
            <div className="flex gap-3 pt-2 items-center">
              {!running ? (
                <Button onClick={startSession} className="flex-1"><Play className="mr-2 h-4 w-4"/>Start {exerciseName}</Button>
              ) : (
                <Button variant="danger" onClick={endSession} className="flex-1">
                  <Square className="mr-2 h-4 w-4" /> End Session
                </Button>
              )}
            </div>

            {/* Tips */}
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <div className="flex items-center gap-2 text-sm">
                <Activity className="h-4 w-4 text-emerald-400" />
                Stand ~2–3m from camera, full body visible, good lighting.
              </div>
            </div>
          </Card>
        </motion.div>
      </div>

      {/* Fullscreen tutorial overlay */}
      {fullscreen === 'tutorial' && example?.url && (
        <div className="fixed inset-0 z-50 bg-black/90 p-4">
          <div className="flex justify-end mb-3">
            <Button variant="secondary" size="sm" onClick={() => setFullscreen(null)}><Minimize2 className="h-4 w-4 mr-1"/>Exit Fullscreen</Button>
          </div>
          <div className="w-full h-full flex items-center justify-center">
            <div className="w-full max-w-5xl">
              {renderEmbeddedVideo(example.url)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function feedbackTextSizeClass(size) {
  switch (size) {
    case 'sm': return 'text-lg md:text-xl lg:text-2xl';
    case 'md': return 'text-xl md:text-2xl lg:text-3xl';
    case 'xl': return 'text-3xl md:text-4xl lg:text-5xl';
    case 'lg':
    default: return 'text-2xl md:text-3xl lg:text-4xl';
  }
}
