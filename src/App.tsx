import React, { useState, useEffect, useRef } from 'react';
import { initializeApp } from 'firebase/app';
import { getDatabase, ref, onValue, set as fbSet, update, remove } from 'firebase/database';
import { get, set as idbSet } from 'idb-keyval';
import { QRCodeSVG } from 'qrcode.react';
import confetti from 'canvas-confetti';
import {
  Trophy,
  Users,
  BarChart3,
  Trash2,
  Sparkles,
  CheckCircle2,
  RefreshCw,
  Download,
  Clock,
  Eye,
  EyeOff,
  Play,
  Square,
} from 'lucide-react';

const firebaseConfig = {
  apiKey: "AIzaSyADzQWBW8q2BU5uU-ZL_CefvYedjZrPE28",
  authDomain: "meetup-draw-3b7b7.firebaseapp.com",
  databaseURL: "https://meetup-draw-3b7b7-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "meetup-draw-3b7b7",
  storageBucket: "meetup-draw-3b7b7.firebasestorage.app",
  messagingSenderId: "146187800604",
  appId: "1:146187800604:web:cb626b0ac6ce2934338fd9",
};

const firebaseApp = initializeApp(firebaseConfig);
const db = getDatabase(firebaseApp);

interface Participant {
  id: string;
  name: string;
  handle: string;
  hasWon: boolean;
  joinedAt: number;
}

interface Poll {
  status: 'idle' | 'open' | 'closed';
  question: string;
  options: string[];
  votes: Record<string, number>;
  showLiveResults: boolean;
}

interface TimerState {
  active: boolean;
  mode: 'draw' | 'poll';
  endTime: number;
  durationSec: number;
}

function downloadCSV(filename: string, rows: string[][]) {
  const csvContent = rows
    .map((row) => row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const urlRoomId = params.get('room');
  const isParticipant = Boolean(urlRoomId);

  const [roomId] = useState<string>(() => {
    if (urlRoomId) return urlRoomId;
    const saved = localStorage.getItem('host_room_id');
    if (saved) return saved;
    const fresh = Math.random().toString(36).substring(2, 8).toUpperCase();
    localStorage.setItem('host_room_id', fresh);
    return fresh;
  });

  // Shared / Host State
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [poll, setPoll] = useState<Poll>({
    status: 'idle',
    question: 'Which topic should we cover next meetup?',
    options: ['AI & Local LLMs', 'WebAssembly & Rust', 'System Design', 'DevOps & Cloud'],
    votes: {},
    showLiveResults: true,
  });
  const [activeTab, setActiveTab] = useState<'raffle' | 'poll'>('raffle');
  const [isDrawing, setIsDrawing] = useState(false);
  const [highlightedName, setHighlightedName] = useState<string | null>(null);
  const [currentWinner, setCurrentWinner] = useState<Participant | null>(null);
  const [fbConnected, setFbConnected] = useState(false);

  // Timer State
  const [timer, setTimer] = useState<TimerState | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [drawTimerSec, setDrawTimerSec] = useState<number>(30);
  const [pollTimerSec, setPollTimerSec] = useState<number>(30);

  // Poll Editor State
  const [draftQuestion, setDraftQuestion] = useState(poll.question);
  const [draftOptions, setDraftOptions] = useState(poll.options.join('\n'));
  const [draftShowLive, setDraftShowLive] = useState<boolean>(true);

  // Participant State
  const [participantId] = useState(() => {
    let id = localStorage.getItem('participant_id');
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem('participant_id', id);
    }
    return id;
  });
  const [nameInput, setNameInput] = useState(() => localStorage.getItem('p_name') || '');
  const [handleInput, setHandleInput] = useState(() => localStorage.getItem('p_handle') || '');
  const [joined, setJoined] = useState(false);
  const [myVote, setMyVote] = useState<number | null>(null);

  // Refs for timer expiration callbacks
  const participantsRef = useRef<Participant[]>(participants);
  participantsRef.current = participants;
  const pollRef = useRef<Poll>(poll);
  pollRef.current = poll;
  const isDrawingRef = useRef<boolean>(isDrawing);
  isDrawingRef.current = isDrawing;
  const triggeredEndTimeRef = useRef<number>(0);

  // Monitor Firebase connection status
  useEffect(() => {
    const connRef = ref(db, '.info/connected');
    return onValue(connRef, (snap) => {
      setFbConnected(Boolean(snap.val()));
    });
  }, []);

  // Load initial local cache on Host
  useEffect(() => {
    if (isParticipant) return;
    get('meetup_participants').then((data) => {
      if (data && Array.isArray(data)) setParticipants(data);
    });
  }, [isParticipant]);

  // Listen to Firebase Room Data (both Host & Participant)
  useEffect(() => {
    const roomRef = ref(db, `rooms/${roomId}`);
    return onValue(roomRef, (snapshot) => {
      const val = snapshot.val();
      if (!val) {
        if (!isParticipant) {
          setCurrentWinner(null);
          setTimer(null);
        } else {
          setJoined(false);
          setMyVote(null);
          setCurrentWinner(null);
          setTimer(null);
          setPoll((prev) => ({ ...prev, status: 'idle', votes: {} }));
        }
        return;
      }

      if (val.participants) {
        const list: Participant[] = Object.values(val.participants);
        list.sort((a, b) => a.joinedAt - b.joinedAt);
        setParticipants(list);
        if (!isParticipant) {
          idbSet('meetup_participants', list);
        } else if (val.participants[participantId]) {
          setJoined(true);
        }
      } else {
        setParticipants([]);
      }

      if (val.poll) {
        const incomingPoll: Poll = {
          status: val.poll.status || 'idle',
          question: val.poll.question || '',
          options: val.poll.options || [],
          votes: val.poll.votes || {},
          showLiveResults: val.poll.showLiveResults !== false,
        };
        setPoll(incomingPoll);
        if (isParticipant && incomingPoll.votes[participantId] !== undefined) {
          setMyVote(incomingPoll.votes[participantId]);
        } else if (isParticipant && incomingPoll.status === 'idle') {
          setMyVote(null);
        }
      }

      if (val.winner) {
        setCurrentWinner((prev) => {
          if (isParticipant && val.winner.id === participantId && prev?.id !== participantId) {
            confetti({ particleCount: 140, spread: 85, origin: { y: 0.6 } });
          }
          return val.winner;
        });
      } else {
        setCurrentWinner(null);
      }

      if (val.timer && val.timer.active) {
        setTimer(val.timer);
      } else {
        setTimer(null);
      }
    });
  }, [roomId, isParticipant, participantId]);

  // Countdown Tick & Auto-Action on Expiry
  useEffect(() => {
    if (!timer || !timer.active) {
      setSecondsLeft(0);
      return;
    }

    const updateTick = () => {
      const remaining = Math.max(0, Math.ceil((timer.endTime - Date.now()) / 1000));
      setSecondsLeft(remaining);

      if (remaining === 0 && !isParticipant && triggeredEndTimeRef.current !== timer.endTime) {
        triggeredEndTimeRef.current = timer.endTime;
        fbSet(ref(db, `rooms/${roomId}/timer`), null);

        if (timer.mode === 'draw') {
          runDrawFromRef();
        } else if (timer.mode === 'poll') {
          // Close poll & reveal results to both stage and clients
          fbSet(ref(db, `rooms/${roomId}/poll/status`), 'closed');
        }
      }
    };

    updateTick();
    const id = setInterval(updateTick, 250);
    return () => clearInterval(id);
  }, [timer, isParticipant, roomId]);

  // Participant Handlers
  const handleParticipantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameInput.trim()) return;
    const cleanName = nameInput.trim();
    const cleanHandle = handleInput.trim();
    localStorage.setItem('p_name', cleanName);
    localStorage.setItem('p_handle', cleanHandle);

    const existing = participants.find((p) => p.id === participantId);
    await fbSet(ref(db, `rooms/${roomId}/participants/${participantId}`), {
      id: participantId,
      name: cleanName,
      handle: cleanHandle,
      hasWon: existing ? existing.hasWon : false,
      joinedAt: existing ? existing.joinedAt : Date.now(),
    });
    setJoined(true);
  };

  const handleCastVote = async (index: number) => {
    if (poll.status !== 'open') return;
    setMyVote(index);
    await fbSet(ref(db, `rooms/${roomId}/poll/votes/${participantId}`), index);
  };

  // Host Draw Logic (safe for both manual click & timer auto-trigger)
  const runDrawFromRef = () => {
    const eligible = participantsRef.current.filter((p) => !p.hasWon);
    if (eligible.length === 0 || isDrawingRef.current) return;

    setIsDrawing(true);
    setCurrentWinner(null);
    fbSet(ref(db, `rooms/${roomId}/winner`), null);

    let ticks = 0;
    const totalTicks = 28;
    const interval = setInterval(async () => {
      const currentEligible = participantsRef.current.filter((p) => !p.hasWon);
      const poolToUse = currentEligible.length > 0 ? currentEligible : eligible;
      const randomCandidate = poolToUse[Math.floor(Math.random() * poolToUse.length)];
      setHighlightedName(randomCandidate.name);
      ticks++;

      if (ticks >= totalTicks) {
        clearInterval(interval);
        const array = new Uint32Array(1);
        window.crypto.getRandomValues(array);
        const winner = poolToUse[array[0] % poolToUse.length];

        setHighlightedName(null);
        setIsDrawing(false);

        const wonRecord = { ...winner, hasWon: true };
        await update(ref(db, `rooms/${roomId}/participants/${winner.id}`), { hasWon: true });
        await fbSet(ref(db, `rooms/${roomId}/winner`), wonRecord);

        confetti({ particleCount: 120, spread: 80, origin: { y: 0.6 } });
      }
    }, 80);
  };

  const startTimer = async (mode: 'draw' | 'poll', durationSec: number) => {
    if (durationSec <= 0) return;
    const newTimer: TimerState = {
      active: true,
      mode,
      endTime: Date.now() + durationSec * 1000,
      durationSec,
    };
    await fbSet(ref(db, `rooms/${roomId}/timer`), newTimer);
  };

  const cancelTimer = async () => {
    await fbSet(ref(db, `rooms/${roomId}/timer`), null);
  };

  const resetWinners = async () => {
    const updates: Record<string, any> = {};
    participants.forEach((p) => {
      updates[`rooms/${roomId}/participants/${p.id}/hasWon`] = false;
    });
    updates[`rooms/${roomId}/winner`] = null;
    await update(ref(db), updates);
  };

  const clearAllData = async () => {
    if (!window.confirm('Clear all participants, winners, timer, and votes?')) return;
    await remove(ref(db, `rooms/${roomId}`));
    await idbSet('meetup_participants', []);
    setParticipants([]);
    setCurrentWinner(null);
    setTimer(null);
    setPoll((prev) => ({ ...prev, status: 'idle', votes: {} }));
  };

  const startPoll = async () => {
    const cleanedOptions = draftOptions
      .split('\n')
      .map((o) => o.trim())
      .filter(Boolean);
    if (!draftQuestion.trim() || cleanedOptions.length < 2) return;

    const newPoll: Poll = {
      status: 'open',
      question: draftQuestion.trim(),
      options: cleanedOptions,
      votes: {},
      showLiveResults: draftShowLive,
    };
    await fbSet(ref(db, `rooms/${roomId}/poll`), newPoll);
  };

  const closeAndPublishPoll = async () => {
    await fbSet(ref(db, `rooms/${roomId}/poll/status`), 'closed');
    if (timer?.mode === 'poll') {
      await cancelTimer();
    }
  };

  const toggleLiveVisibility = async () => {
    await fbSet(ref(db, `rooms/${roomId}/poll/showLiveResults`), !poll.showLiveResults);
  };

  // CSV Exports
  const handleExportParticipants = () => {
    const rows = [
      ['Name', 'Handle / Email', 'Status', 'Joined At'],
      ...participants.map((p) => [
        p.name,
        p.handle || '-',
        p.hasWon ? 'Winner' : 'Eligible',
        new Date(p.joinedAt).toLocaleString(),
      ]),
    ];
    downloadCSV(`meetup-raffle-${roomId}.csv`, rows);
  };

  const handleExportPoll = () => {
    const total = Object.keys(poll.votes).length;
    const rows = [
      ['Question', poll.question],
      ['Option', 'Votes', 'Percentage'],
      ...poll.options.map((opt, idx) => {
        const count = Object.values(poll.votes).filter((v) => v === idx).length;
        const pct = total > 0 ? `${Math.round((count / total) * 100)}%` : '0%';
        return [opt, String(count), pct];
      }),
    ];
    downloadCSV(`meetup-poll-${roomId}.csv`, rows);
  };

  const eligibleParticipants = participants.filter((p) => !p.hasWon);
  const pastWinners = participants.filter((p) => p.hasWon);
  const totalVotes = Object.keys(poll.votes).length;

  // ==========================================
  // VIEW 1: PARTICIPANT MOBILE VIEW
  // ==========================================
  if (isParticipant) {
    const canSeePollResults =
      poll.status === 'closed' || (poll.status === 'open' && poll.showLiveResults);

    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-4 bg-slate-950">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono uppercase tracking-wider px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-300">
              Room: {roomId}
            </span>
            <span className="flex items-center gap-1.5 text-xs text-slate-400">
              <span
                className={`w-2 h-2 rounded-full ${
                  fbConnected ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
                }`}
              />
              {fbConnected ? 'Live Connected' : 'Connecting...'}
            </span>
          </div>

          {/* Live Countdown Banner on Participant Phone */}
          {timer && timer.active && secondsLeft > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-between">
              <div className="flex items-center gap-2 text-amber-300 text-sm font-semibold">
                <Clock className="w-4 h-4 animate-pulse" />
                <span>{timer.mode === 'draw' ? 'Raffle Draw in:' : 'Poll closes in:'}</span>
              </div>
              <span className="font-mono text-xl font-extrabold text-amber-200">
                {formatSeconds(secondsLeft)}
              </span>
            </div>
          )}

          {/* Live Winner Banner on Participant Phone */}
          {currentWinner && (
            <div
              className={`p-4 rounded-xl border text-center space-y-1 ${
                currentWinner.id === participantId
                  ? 'bg-amber-500/20 border-amber-400 text-amber-100'
                  : 'bg-indigo-500/15 border-indigo-500/40 text-indigo-100'
              }`}
            >
              <div className="flex items-center justify-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-300">
                <Sparkles className="w-4 h-4" />
                {currentWinner.id === participantId ? 'Congratulations! You Won!' : 'Raffle Winner'}
              </div>
              <p className="text-xl font-extrabold text-white">{currentWinner.name}</p>
              {currentWinner.handle && (
                <p className="text-xs text-indigo-300">{currentWinner.handle}</p>
              )}
            </div>
          )}

          {!joined ? (
            <form onSubmit={handleParticipantSubmit} className="space-y-4">
              <h1 className="text-2xl font-bold text-white">Join the Meetup Draw</h1>
              <p className="text-sm text-slate-400">
                Enter your details below to enter the raffle and participate in live polls.
              </p>
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="e.g. Elena Papadopoulou"
                  className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">
                  Email or Social Handle (Optional)
                </label>
                <input
                  type="text"
                  value={handleInput}
                  onChange={(e) => setHandleInput(e.target.value)}
                  placeholder="e.g. @elena_dev or elena@email.com"
                  className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <button
                type="submit"
                className="w-full py-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 font-semibold text-white transition"
              >
                Enter Raffle
              </button>
            </form>
          ) : (
            <div className="space-y-5">
              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3">
                <CheckCircle2 className="text-emerald-400 shrink-0" />
                <div>
                  <p className="font-semibold text-emerald-200 text-sm">
                    You're in the draw, {nameInput}!
                  </p>
                  <p className="text-xs text-emerald-300/80">Keep this tab open for live updates.</p>
                </div>
              </div>

              {poll.status !== 'idle' ? (
                <div className="space-y-3 pt-3 border-t border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-indigo-400">
                      {poll.status === 'open' ? 'Live Poll — Tap to Vote' : 'Poll Results'}
                    </span>
                    {canSeePollResults && (
                      <span className="text-xs text-slate-400">{totalVotes} votes</span>
                    )}
                  </div>
                  <h2 className="text-lg font-bold text-white">{poll.question}</h2>

                  <div className="space-y-2.5">
                    {poll.options.map((opt, idx) => {
                      const count = Object.values(poll.votes).filter((v) => v === idx).length;
                      const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
                      const isMyChoice = myVote === idx;

                      return (
                        <button
                          key={idx}
                          disabled={poll.status !== 'open'}
                          onClick={() => handleCastVote(idx)}
                          className={`w-full text-left p-3.5 rounded-xl border transition relative overflow-hidden ${
                            isMyChoice
                              ? 'bg-indigo-600/20 border-indigo-400 text-white'
                              : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                          }`}
                        >
                          {canSeePollResults && (
                            <div
                              className="absolute inset-y-0 left-0 bg-indigo-500/25 transition-all duration-300"
                              style={{ width: `${pct}%` }}
                            />
                          )}
                          <div className="relative flex justify-between items-center font-medium text-sm">
                            <span>
                              {opt} {isMyChoice && '✓'}
                            </span>
                            {canSeePollResults && (
                              <span className="text-xs text-slate-300 font-semibold">
                                {count} ({pct}%)
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {poll.status === 'open' && !poll.showLiveResults && (
                    <p className="text-xs text-center text-slate-400 pt-1">
                      Results are hidden until the poll closes to keep voting unbiased.
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-center text-sm text-slate-500 py-3">
                  Waiting for host to launch a poll or start the draw...
                </p>
              )}

              <button
                onClick={() => setJoined(false)}
                className="w-full text-xs text-slate-500 hover:text-slate-300"
              >
                Edit my name / handle
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ==========================================
  // VIEW 2: HOST PROJECTOR / STAGE VIEW
  // ==========================================
  const joinUrl = `${window.location.origin}${window.location.pathname}?room=${roomId}`;
  const hostCanSeePollResults = poll.status === 'closed' || poll.showLiveResults;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 md:p-10">
      <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* LEFT COLUMN: QR Code, Countdown Timer & Pool */}
        <div className="lg:col-span-4 space-y-6">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center space-y-4">
            <h2 className="text-lg font-bold text-white">Scan to Join & Vote</h2>
            <div className="bg-white p-4 rounded-xl inline-block">
              <QRCodeSVG value={joinUrl} size={190} />
            </div>

            {/* Active Countdown Display Directly Under QR Code */}
            {timer && timer.active && secondsLeft > 0 && (
              <div className="p-4 rounded-xl bg-amber-500/15 border border-amber-500/40 space-y-1">
                <div className="flex items-center justify-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-300">
                  <Clock className="w-4 h-4 animate-pulse" />
                  {timer.mode === 'draw' ? 'Auto-Draw Countdown' : 'Poll Closing In'}
                </div>
                <div className="font-mono text-4xl font-black text-white">
                  {formatSeconds(secondsLeft)}
                </div>
                <button
                  onClick={cancelTimer}
                  className="text-xs text-amber-300/80 hover:text-amber-200 underline pt-1"
                >
                  Cancel Timer
                </button>
              </div>
            )}

            <div className="text-xs text-slate-400 break-all bg-slate-950 p-2.5 rounded-lg border border-slate-800">
              {joinUrl}
            </div>
            <div className="flex justify-center gap-4 text-xs text-slate-400 pt-1">
              <span className="flex items-center gap-1">
                <Users className="w-4 h-4 text-indigo-400" /> {participants.length} Registered
              </span>
              <span className="flex items-center gap-1">
                <span
                  className={`w-2 h-2 rounded-full ${
                    fbConnected ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
                  }`}
                />
                {fbConnected ? 'Firebase Synced' : 'Connecting...'}
              </span>
            </div>
          </div>

          {/* Participant Roster */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-slate-200">
                Pool ({eligibleParticipants.length}/{participants.length})
              </h3>
              <div className="flex items-center gap-3">
                {participants.length > 0 && (
                  <button
                    onClick={handleExportParticipants}
                    title="Export Participants & Winners to CSV"
                    className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" /> CSV
                  </button>
                )}
                <button
                  onClick={clearAllData}
                  title="Reset everything"
                  className="text-xs text-rose-400 hover:text-rose-300 flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Reset
                </button>
              </div>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-2 pr-1">
              {participants.length === 0 && (
                <p className="text-sm text-slate-500 text-center py-6">
                  Waiting for attendees to scan the QR code...
                </p>
              )}
              {participants.map((p) => (
                <div
                  key={p.id}
                  className={`flex items-center justify-between px-3 py-2 rounded-lg text-sm ${
                    p.hasWon
                      ? 'bg-slate-950/50 text-slate-500 line-through'
                      : 'bg-slate-950 text-slate-200'
                  }`}
                >
                  <div>
                    <span className="font-medium">{p.name}</span>
                    {p.handle && <span className="text-xs text-slate-500 ml-2">{p.handle}</span>}
                  </div>
                  {p.hasWon && (
                    <span className="text-[10px] uppercase px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 no-underline">
                      Won
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Stage Area */}
        <div className="lg:col-span-8 space-y-6">
          <div className="flex gap-3 bg-slate-900 p-1.5 rounded-xl border border-slate-800 w-fit">
            <button
              type="button"
              onClick={() => setActiveTab('raffle')}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition ${
                activeTab === 'raffle'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Trophy className="w-4 h-4" /> Raffle Draw
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('poll')}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition ${
                activeTab === 'poll'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <BarChart3 className="w-4 h-4" /> Topic / Poll Voting
            </button>
          </div>

          {activeTab === 'raffle' ? (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 flex flex-col items-center justify-center min-h-[440px] text-center space-y-8">
              {isDrawing ? (
                <div className="space-y-2">
                  <p className="text-sm uppercase tracking-widest text-indigo-400 animate-pulse">
                    Selecting Winner...
                  </p>
                  <div className="text-4xl md:text-6xl font-extrabold text-white">
                    {highlightedName}
                  </div>
                </div>
              ) : currentWinner ? (
                <div className="space-y-3">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/20 text-amber-300 text-sm font-semibold">
                    <Sparkles className="w-4 h-4" /> Winner! (Sent to Phones)
                  </span>
                  <h1 className="text-4xl md:text-6xl font-extrabold text-white">
                    {currentWinner.name}
                  </h1>
                  {currentWinner.handle && (
                    <p className="text-xl text-indigo-300">{currentWinner.handle}</p>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <Trophy className="w-16 h-16 text-slate-700 mx-auto mb-2" />
                  <h1 className="text-3xl font-bold text-slate-200">Ready to Draw</h1>
                  <p className="text-slate-400">
                    {eligibleParticipants.length} eligible participants in the pool
                  </p>
                </div>
              )}

              {/* Draw Controls: Instant Draw OR Timed Auto-Draw */}
              <div className="flex flex-col sm:flex-row items-center gap-4">
                <button
                  type="button"
                  onClick={runDrawFromRef}
                  disabled={eligibleParticipants.length === 0 || isDrawing}
                  className="px-8 py-4 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed text-lg font-bold text-white shadow-lg shadow-indigo-600/20 transition"
                >
                  {isDrawing ? 'Drawing...' : 'Draw Now'}
                </button>

                <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 p-2 rounded-2xl">
                  <Clock className="w-4 h-4 text-amber-400 ml-2" />
                  <select
                    value={drawTimerSec}
                    onChange={(e) => setDrawTimerSec(Number(e.target.value))}
                    className="bg-transparent text-sm font-medium text-slate-200 focus:outline-none px-1"
                  >
                    <option value={15} className="bg-slate-900">15 sec</option>
                    <option value={30} className="bg-slate-900">30 sec</option>
                    <option value={60} className="bg-slate-900">1 min</option>
                    <option value={120} className="bg-slate-900">2 min</option>
                    <option value={300} className="bg-slate-900">5 min</option>
                  </select>
                  <button
                    type="button"
                    disabled={eligibleParticipants.length === 0 || isDrawing || timer?.active}
                    onClick={() => startTimer('draw', drawTimerSec)}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-sm font-semibold text-white transition"
                  >
                    <Play className="w-3.5 h-3.5" /> Timed Draw
                  </button>
                </div>
              </div>

              {pastWinners.length > 0 && (
                <div className="w-full pt-6 border-t border-slate-800 flex items-center justify-between text-sm">
                  <span className="text-slate-400">
                    Previous winners excluded: <strong>{pastWinners.length}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={resetWinners}
                    className="flex items-center gap-1 text-indigo-400 hover:text-indigo-300"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Re-include winners
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 space-y-6">
              <div className="space-y-4">
                <h2 className="text-xl font-bold text-white">Configure Live Poll</h2>
                <input
                  type="text"
                  value={draftQuestion}
                  onChange={(e) => setDraftQuestion(e.target.value)}
                  placeholder="Enter poll question..."
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white"
                />
                <textarea
                  rows={3}
                  value={draftOptions}
                  onChange={(e) => setDraftOptions(e.target.value)}
                  placeholder="One option per line..."
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-white text-sm"
                />

                {/* Result Visibility Toggle (Live vs At End of Poll) */}
                <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-950 border border-slate-800 p-3.5 rounded-xl">
                  <div className="flex items-center gap-2.5">
                    {draftShowLive ? (
                      <Eye className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <EyeOff className="w-4 h-4 text-amber-400" />
                    )}
                    <div>
                      <p className="text-sm font-medium text-slate-200">
                        {draftShowLive
                          ? 'Show Results Live While Voting'
                          : 'Hide Results Until Poll Closes (Unbiased)'}
                      </p>
                      <p className="text-xs text-slate-500">
                        {draftShowLive
                          ? 'Stage & phones see live percentages immediately.'
                          : 'Results stay hidden until you close the poll or timer finishes.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDraftShowLive(!draftShowLive)}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                      draftShowLive
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    }`}
                  >
                    {draftShowLive ? 'Mode: Live Results' : 'Mode: Show at End'}
                  </button>
                </div>

                {/* Launch Controls: Open Poll + Optional Poll Timer */}
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={startPoll}
                    className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 font-semibold text-sm text-white"
                  >
                    {poll.status !== 'idle' ? 'Launch New Poll' : 'Push Poll to Phones'}
                  </button>

                  {poll.status === 'open' && (
                    <>
                      <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 px-3 py-1.5 rounded-xl">
                        <Clock className="w-4 h-4 text-amber-400" />
                        <select
                          value={pollTimerSec}
                          onChange={(e) => setPollTimerSec(Number(e.target.value))}
                          className="bg-transparent text-xs font-medium text-slate-200 focus:outline-none"
                        >
                          <option value={15} className="bg-slate-900">15 sec</option>
                          <option value={30} className="bg-slate-900">30 sec</option>
                          <option value={60} className="bg-slate-900">1 min</option>
                          <option value={120} className="bg-slate-900">2 min</option>
                          <option value={300} className="bg-slate-900">5 min</option>
                        </select>
                        <button
                          type="button"
                          disabled={timer?.active}
                          onClick={() => startTimer('poll', pollTimerSec)}
                          className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-xs font-semibold text-white"
                        >
                          Start Timer
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={closeAndPublishPoll}
                        className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold text-white"
                      >
                        <Square className="w-3.5 h-3.5" /> Close Poll & Publish Results
                      </button>
                    </>
                  )}
                </div>
              </div>

              {poll.status !== 'idle' && (
                <div className="pt-6 border-t border-slate-800 space-y-4">
                  <div className="flex flex-wrap justify-between items-center gap-2">
                    <div>
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded mr-2 ${
                          poll.status === 'open'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-slate-700 text-slate-300'
                        }`}
                      >
                        {poll.status === 'open' ? 'Voting Open' : 'Closed — Results Published'}
                      </span>
                      <h3 className="text-lg font-bold text-white inline">{poll.question}</h3>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-sm text-slate-400">{totalVotes} total votes</span>
                      {poll.status === 'open' && (
                        <button
                          type="button"
                          onClick={toggleLiveVisibility}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300"
                        >
                          {poll.showLiveResults ? 'Hide Live Bars' : 'Reveal Live Bars'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleExportPoll}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-emerald-400"
                      >
                        <Download className="w-3.5 h-3.5" /> Export CSV
                      </button>
                    </div>
                  </div>

                  {!hostCanSeePollResults ? (
                    <div className="p-8 rounded-xl bg-slate-950 border border-slate-800 text-center space-y-2">
                      <EyeOff className="w-8 h-8 text-amber-400 mx-auto" />
                      <p className="font-semibold text-slate-200">
                        Results Hidden While Voting Is Open ({totalVotes} votes collected)
                      </p>
                      <p className="text-xs text-slate-400">
                        Click "Close Poll & Publish Results" (or wait for the timer) to reveal the
                        results on stage and on all phones.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {poll.options.map((option, idx) => {
                        const count = Object.values(poll.votes).filter((v) => v === idx).length;
                        const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
                        return (
                          <div key={idx} className="space-y-1">
                            <div className="flex justify-between text-sm">
                              <span className="font-medium text-slate-200">{option}</span>
                              <span className="text-slate-400">
                                {count} ({pct}%)
                              </span>
                            </div>
                            <div className="w-full h-3 bg-slate-950 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-indigo-500 transition-all duration-300"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
