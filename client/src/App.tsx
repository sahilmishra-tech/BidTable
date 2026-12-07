import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { io, type Socket } from "socket.io-client";
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bell, Check, ChevronDown, CircleHelp, Copy, Crown, Download,
  FileText, Heart, LoaderCircle, LogOut, Menu, Plus, Search, ShieldCheck, Sparkles,
  Timer, Trophy, Users, Volume2, VolumeX, Wallet, X
} from "lucide-react";
import { API_URL, request } from "./api";
import { auctionSetForRole, nextBid } from "./auction";
import { playAuctionSound, unlockAuctionAudio } from "./sounds";
import type { FriendData, Identity, Player, Room, Team } from "./types";
import samplePlayersCsv from "../../sample-players.csv?raw";

type AuthResponse = { token: string; identity: Identity; recoveryCode?: string };
type AuctionFeedback = { id: string; kind: "pending" | "bid" | "sold" | "unsold"; playerName: string; teamName?: string; amount?: number; isMine: boolean };
type BidUpdate = { playerId: string; amount: number; teamId: string; endsAt: number };
const franchises = ["Chennai Super Kings", "Delhi Capitals", "Gujarat Titans", "Kolkata Knight Riders", "Lucknow Super Giants", "Mumbai Indians", "Punjab Kings", "Rajasthan Royals", "Royal Challengers Bengaluru", "Sunrisers Hyderabad"];
const defaultBidTiers = [{ below: 100, increment: 5 }, { below: 200, increment: 10 }, { below: 500, increment: 20 }, { below: null, increment: 25 }];
const defaultAuctionRoleOrder: Room["settings"]["auctionRoleOrder"] = ["Batters", "Bowlers", "Wicketkeepers", "All-rounders"];
const money = (lakhs: number) => `₹${lakhs >= 100 ? `${(lakhs / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })} Cr` : `${lakhs} L`}`;
const normalizeSettings = (roomSettings: Room["settings"]): Room["settings"] => ({
  ...roomSettings,
  timerSeconds: Math.max(10, roomSettings.timerSeconds),
  auctionSetSize: roomSettings.auctionSetSize ?? 20,
  auctionRoleOrder: roomSettings.auctionRoleOrder ?? defaultAuctionRoleOrder
});

function AuctionCountdown({ endsAt }: { endsAt?: number }) {
  const [secondsLeft, setSecondsLeft] = useState(() => endsAt ? Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)) : 0);

  useEffect(() => {
    if (!endsAt) {
      setSecondsLeft(0);
      return;
    }
    const update = () => setSecondsLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [endsAt]);

  return <div className={`countdown ${secondsLeft <= 5 ? "urgent" : ""}`}><Timer size={15} /><b>{String(Math.floor(secondsLeft / 60)).padStart(2, "0")}:{String(secondsLeft % 60).padStart(2, "0")}</b><small>TIME LEFT</small></div>;
}

function App() {
  const [identity, setIdentity] = useState<Identity | null>(() => {
    try { return JSON.parse(localStorage.getItem("auction-identity") ?? "null") as Identity | null; } catch { return null; }
  });
  const [token, setToken] = useState(() => localStorage.getItem("auction-token") ?? "");
  const [authMode, setAuthMode] = useState<"login" | "register" | "guest" | "recover">("login");
  const [page, setPage] = useState<"home" | "friends" | "room">("home");
  const [room, setRoom] = useState<Room | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [socketStatus, setSocketStatus] = useState<"connecting" | "connected" | "disconnected">("disconnected");
  const [friends, setFriends] = useState<FriendData>({ friends: [], incoming: [], outgoing: [] });
  const [friendQuery, setFriendQuery] = useState("");
  const [friendListQuery, setFriendListQuery] = useState("");
  const [friendsRoomCode, setFriendsRoomCode] = useState("");
  const [friendResults, setFriendResults] = useState<{ id: string; username: string }[]>([]);
  const [invites, setInvites] = useState<{ id: string; roomCode: string }[]>([]);
  const [savedPools, setSavedPools] = useState<{ id: string; name: string; source: string; playerCount: number }[]>([]);
  const [selectedPoolId, setSelectedPoolId] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [teamName, setTeamName] = useState("");
  const [customTeam, setCustomTeam] = useState("");
  const [settings, setSettings] = useState({ minSquadSize: 11, maxSquadSize: 15, purse: 12000, timerSeconds: 10, auctionSetSize: 20 as 10 | 15 | 20, auctionRoleOrder: defaultAuctionRoleOrder, bidTiers: defaultBidTiers, allowDuplicateTeams: false, roleRequirements: {} as Record<string, number> });
  const [playerFile, setPlayerFile] = useState<File | null>(null);
  const [rowErrors, setRowErrors] = useState<string[]>([]);
  const [editingPlayer, setEditingPlayer] = useState<Player | null>(null);
  const [playerDraft, setPlayerDraft] = useState({ name: "", role: "", capStatus: "Capped" as Player["capStatus"], status: "Indian" as Player["status"], basePrice: 0 });
  const [bidPending, setBidPending] = useState(false);
  const [pendingBidAmount, setPendingBidAmount] = useState<number | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(() => localStorage.getItem("auction-sound") !== "off");
  const [auctionResult, setAuctionResult] = useState<AuctionFeedback | null>(null);
  const [selectedXI, setSelectedXI] = useState<string[]>([]);
  const [tradeTarget, setTradeTarget] = useState("");
  const [tradeOffer, setTradeOffer] = useState("");
  const [tradeRequest, setTradeRequest] = useState("");
  const [tournamentPrompt, setTournamentPrompt] = useState("");
  const [mobileMenu, setMobileMenu] = useState(false);
  const previousRoomRef = useRef<Room | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const ownParticipant = room?.participants.find((person) => person.userId === identity?.id);
  const ownTeam = (ownParticipant?.seatRole ?? "player") === "player" ? ownParticipant?.team : undefined;
  const watchedTeam = ownParticipant?.formerTeamId
    ? room?.participants.find((person) => person.team?.id === ownParticipant.formerTeamId)?.team
    : ownParticipant?.team;
  const currentPlayer = room?.players.find((player) => player.id === room.currentPlayerId);
  const currentSet = currentPlayer ? auctionSetForRole(currentPlayer.role, currentPlayer.capStatus) : undefined;
  const currentPlayerIndex = room?.players.findIndex((player) => player.id === room.currentPlayerId) ?? -1;
  const upcomingPlayers = room && currentSet && currentPlayerIndex >= 0
    ? room.players.slice(currentPlayerIndex + 1).filter((player) => player.state === "available" && auctionSetForRole(player.role, player.capStatus) === currentSet).slice(0, 12)
    : [];
  const auctionResults = room?.players.filter((player) => player.state === "sold" || player.state === "unsold").reverse() ?? [];
  const host = room?.hostId === identity?.id;
  const eligibleCount = room?.participants.filter((person) => (person.seatRole ?? "player") === "player" && person.team && !person.team.disqualifiedReason).length ?? 0;
  const playerCount = room?.participants.filter((person) => (person.seatRole ?? "player") === "player").length ?? 0;
  const vacatedTeamAvailable = room?.participants.some((person) => (person.seatRole ?? "player") === "spectator" && person.team) ?? false;
  const roomSocketUrl = API_URL;

  const setRoomLocation = (code?: string) => {
    const url = new URL(window.location.href);
    if (code) url.searchParams.set("room", code);
    else url.searchParams.delete("room");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  };

  const run = async <T,>(action: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await action();
      if (success) setNotice(success);
      return result;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong.");
      return undefined;
    } finally { setBusy(false); }
  };

  const saveAuth = (result: AuthResponse) => {
    localStorage.setItem("auction-token", result.token);
    localStorage.setItem("auction-identity", JSON.stringify(result.identity));
    setToken(result.token);
    setIdentity(result.identity);
    setPage("home");
    setNotice(result.recoveryCode ? `Save this recovery code now. It will only be shown once: ${result.recoveryCode}` : "");
  };

  const authenticate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form.entries());
    const endpoint = authMode === "register" ? "/auth/register" : authMode === "guest" ? "/auth/guest" : authMode === "recover" ? "/auth/recover" : "/auth/login";
    await run(async () => {
      const result = await request<AuthResponse>(endpoint, { method: "POST", body: JSON.stringify(payload) });
      if (authMode === "recover") setNotice("Password updated. Sign in with your new password.");
      else saveAuth(result);
      return result;
    });
  };

  const signOut = () => {
    setRoomLocation();
    localStorage.removeItem("auction-token");
    localStorage.removeItem("auction-identity");
    setToken("");
    setIdentity(null);
    setRoom(null);
    setPage("home");
    setError("");
    setNotice("");
  };

  const loadFriends = async () => {
    if (!identity || identity.guest) return;
    const data = await request<FriendData>("/friends");
    setFriends(data);
    const [pending, pools] = await Promise.all([
      request<{ invites: { id: string; roomCode: string }[] }>("/invites"),
      request<{ pools: { id: string; name: string; source: string; playerCount: number }[] }>("/player-pools")
    ]);
    setInvites(pending.invites);
    setSavedPools(pools.pools);
  };

  useEffect(() => {
    if (identity && token) {
      loadFriends().catch((caught) => {
        setError(caught instanceof Error ? caught.message : "Could not load your account data.");
      });
    }
  }, [identity, token]);

  useEffect(() => {
    if (!room || !token) return;
    previousRoomRef.current = null;
    setSocketStatus("connecting");
    const socket: Socket = io(roomSocketUrl, { auth: { token }, transports: ["websocket", "polling"] });
    socket.on("connect", () => {
      setSocketStatus("connected");
      socket.emit("room:join", room.code, (result: { error?: string }) => {
        if (result?.error) setError(result.error);
      });
    });
    socket.on("disconnect", () => setSocketStatus("disconnected"));
    socket.on("connect_error", () => setSocketStatus("disconnected"));
    socket.on("room:state", (next: Room) => {
      const previous = previousRoomRef.current;
      const ownTeamId = next.participants.find((person) => person.userId === identity?.id)?.team?.id;
      if (previous?.currentPlayerId) {
        const completedPlayer = next.players.find((player) => player.id === previous.currentPlayerId && (player.state === "sold" || player.state === "unsold"));
        if (completedPlayer) {
          const sold = completedPlayer.state === "sold";
          const winningTeam = next.participants.find((person) => person.team?.id === completedPlayer.soldTo)?.team;
          const isMine = Boolean(sold && winningTeam && winningTeam.id === ownTeamId);
          setAuctionResult({
            id: `${completedPlayer.id}-${Date.now()}`,
            kind: sold ? "sold" : "unsold",
            isMine,
            playerName: completedPlayer.name,
            teamName: winningTeam?.name,
            amount: completedPlayer.soldPrice
          });
          if (soundEnabledRef.current) playAuctionSound(isMine ? "win" : sold ? "sold" : "unsold");
        }
      }
      if (previous && previous.currentPlayerId === next.currentPlayerId && previous.currentBidder !== next.currentBidder && next.currentBidder === ownTeamId && soundEnabledRef.current) {
        playAuctionSound("bid");
      }
      previousRoomRef.current = next;
      setRoom(next);
      setSettings(normalizeSettings(next.settings));
      const own = next.participants.find((person) => person.userId === identity?.id)?.team;
      if (own) setSelectedXI(own.playingXi);
    });
    socket.on("auction:bid", (bid: BidUpdate) => {
      const current = previousRoomRef.current;
      if (!current || current.currentPlayerId !== bid.playerId) return;
      const next = { ...current, currentBid: bid.amount, currentBidder: bid.teamId, endsAt: bid.endsAt };
      previousRoomRef.current = next;
      setRoom(next);
      const ownTeam = next.participants.find((person) => person.userId === identity?.id)?.team;
      if (ownTeam?.id === bid.teamId) {
        const player = next.players.find((item) => item.id === bid.playerId);
        if (player) setAuctionResult({ id: `${player.id}-${Date.now()}`, kind: "bid", isMine: false, playerName: player.name, teamName: ownTeam.name, amount: bid.amount });
        if (soundEnabledRef.current) playAuctionSound("bid");
      }
    });
    return () => { socket.disconnect(); };
  }, [room?.code, token, roomSocketUrl]);

  useEffect(() => {
    const unlock = () => unlockAuctionAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  useEffect(() => {
    if (!room || room.phase !== "complete") return;
    let active = true;
    request<{ prompt: string }>(`/rooms/${room.code}/export-options`, {
      method: "PUT",
      body: JSON.stringify(room.exportOptions)
    }).then((result) => {
      if (active) setTournamentPrompt(result.prompt);
    }).catch((caught) => {
      if (active) setError(caught instanceof Error ? caught.message : "Could not generate the tournament prompt.");
    });
    return () => { active = false; };
  }, [room?.code, room?.phase, room?.exportOptions.format, room?.exportOptions.impactPlayer]);

  const openRoom = async (code: string, create = false) => {
    const normalized = code.trim().toUpperCase();
    if (create) {
      const result = await run(() => request<{ room: Room }>("/rooms", { method: "POST", body: "{}" }));
      if (result) { setRoom(result.room); setSettings(normalizeSettings(result.room.settings)); setSelectedPoolId(result.room.playerPoolId ?? ""); setTournamentPrompt(""); setPage("room"); setRoomLocation(result.room.code); setError(""); }
      return;
    }
    const result = await run(() => request<{ room: Room }>(`/rooms/${normalized}/join`, { method: "POST", body: "{}" }));
    if (result) { setRoom(result.room); setSettings(normalizeSettings(result.room.settings)); setSelectedPoolId(result.room.playerPoolId ?? ""); setTournamentPrompt(""); setPage("room"); setRoomLocation(result.room.code); setError(""); }
  };

  useEffect(() => {
    const sharedCode = new URLSearchParams(window.location.search).get("room");
    if (identity && token && sharedCode && !room) openRoom(sharedCode);
  }, [identity, token]);

  const refreshRoom = async () => {
    if (!room) return;
    const result = await request<{ room: Room }>(`/rooms/${room.code}`);
    setRoom(result.room);
  };

  const saveSettings = async (event: FormEvent) => {
    event.preventDefault();
    const result = await run(() => request<{ room: Room }>(`/rooms/${room!.code}/settings`, { method: "PUT", body: JSON.stringify(settings) }), "Room settings saved.");
    if (result) {
      setRoom(result.room);
      setSettings(normalizeSettings(result.room.settings));
    }
  };

  const chooseTeam = async (name: string) => {
    const result = await run(() => request<{ room: Room }>(`/rooms/${room!.code}/team`, { method: "PUT", body: JSON.stringify({ name }) }), "Team saved.");
    if (result) { setRoom(result.room); setTeamName(name); }
  };

  const importPool = async (fileOverride?: File) => {
    const selectedFile = fileOverride ?? playerFile;
    if (!selectedFile || !room) return;
    const form = new FormData();
    form.append("file", selectedFile);
    setBusy(true);
    setError("");
    setRowErrors([]);
    try {
      const response = await fetch(`${API_URL}/api/rooms/${room.code}/players/import`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
      const payload = await response.json();
      if (!response.ok) {
        if (payload.errors) setRowErrors(payload.errors);
        else setError(payload.error ?? "Player import failed.");
        return;
      }
      setRoom(payload.room);
      setSelectedPoolId(payload.savedPoolId ?? "");
      setPlayerFile(selectedFile);
      setNotice(`${payload.imported} players imported from ${selectedFile.name}.`);
      if (!identity?.guest) loadFriends().catch((caught) => setError(caught instanceof Error ? caught.message : "Could not reload saved pools."));
    } catch (caught) {
      setError(caught instanceof TypeError
        ? `Cannot reach the auction server at ${API_URL}. Check the backend connection and VITE_API_URL.`
        : caught instanceof Error ? caught.message : "Player import failed.");
    } finally { setBusy(false); }
  };

  const actionRoom = async (path: string, method = "POST", body: unknown = {}, success?: string) => {
    const result = await run(() => request<{ room: Room; prompt?: string; eligibleCount?: number }>(`/rooms/${room!.code}${path}`, { method, body: JSON.stringify(body) }), success);
    if (result?.room) setRoom(result.room);
    if (result?.prompt) setTournamentPrompt(result.prompt);
    return result;
  };

  const placeBid = async () => {
    if (!room || !ownTeam || !currentPlayer) return;
    const amount = nextBid(room);
    setBidPending(true);
    setPendingBidAmount(amount);
    setAuctionResult({ id: `${currentPlayer.id}-${Date.now()}`, kind: "pending", isMine: false, playerName: currentPlayer.name, teamName: ownTeam.name, amount });
    const result = await run(() => request<{ bid: BidUpdate }>(`/rooms/${room.code}/bid`, {
      method: "POST",
      body: JSON.stringify({ amount })
    }));
    if (result?.bid) {
      setRoom((current) => current && current.currentPlayerId === result.bid.playerId
        ? { ...current, currentBid: result.bid.amount, currentBidder: result.bid.teamId, endsAt: result.bid.endsAt }
        : current);
      setAuctionResult({ id: `${currentPlayer.id}-${Date.now()}`, kind: "bid", isMine: false, playerName: currentPlayer.name, teamName: ownTeam.name, amount: result.bid.amount });
    } else {
      setAuctionResult(null);
    }
    setPendingBidAmount(null);
    setBidPending(false);
  };

  const toggleAuctionSound = () => {
    const enabled = !soundEnabled;
    setSoundEnabled(enabled);
    localStorage.setItem("auction-sound", enabled ? "on" : "off");
    if (enabled) {
      unlockAuctionAudio();
      playAuctionSound("bid");
    }
  };

  const removeParticipant = async (userId: string, username: string) => {
    if (!room || !window.confirm(`Remove ${username} from the player seats? Their team will be kept for a replacement or for them to reclaim later.`)) return;
    await actionRoom(`/participants/${encodeURIComponent(userId)}/remove`);
  };

  const promoteParticipant = async (userId: string) => {
    await actionRoom(`/participants/${encodeURIComponent(userId)}/promote`);
  };

  const searchFriends = async (event: FormEvent) => {
    event.preventDefault();
    const result = await run(() => request<{ users: { id: string; username: string }[] }>(`/friends/search?username=${encodeURIComponent(friendQuery)}`));
    if (result) setFriendResults(result.users);
  };

  const sendFriendRequest = async (username: string) => {
    await run(() => request("/friends/requests", { method: "POST", body: JSON.stringify({ username }) }), `Friend request sent to ${username}.`);
    await loadFriends();
  };

  const respondRequest = async (id: string, action: "accept" | "decline" | "revoke") => {
    await run(() => request(`/friends/requests/${id}/respond`, { method: "POST", body: JSON.stringify({ action }) }), action === "accept" ? "Friend request accepted." : "Request updated.");
    await loadFriends();
  };

  const sendRoomInvite = async (username: string) => {
    await run(() => request(`/rooms/${room!.code}/invite`, { method: "POST", body: JSON.stringify({ username }) }), `Invitation sent to ${username}.`);
  };

  const inviteFriend = async (username: string) => {
    const code = room?.code ?? friendsRoomCode.trim();
    if (!code) { setError("Enter a room code first. Only a room participant can send invitations."); return; }
    await run(() => request(`/rooms/${code}/invite`, { method: "POST", body: JSON.stringify({ username }) }), `Invitation sent to ${username}.`);
  };

  const setTierIncrement = (index: number, increment: number) => {
    setSettings((current) => ({ ...current, bidTiers: current.bidTiers.map((tier, tierIndex) => tierIndex === index ? { ...tier, increment } : tier) }));
  };

  const downloadExport = async (kind: "md" | "pdf") => {
    await run(() => request(`/rooms/${room!.code}/export.${kind}`));
  };

  const copyRoomLink = async () => {
    const link = `${window.location.origin}/?room=${room?.code}`;
    await navigator.clipboard.writeText(link);
    setNotice("Room link copied. Anyone can join with the link or room code.");
  };

  const mainTeamForBid = useMemo(() => ownTeam, [ownTeam]);

  if (!identity) {
    const title = authMode === "register" ? "Create your account" : authMode === "guest" ? "Join as a guest" : authMode === "recover" ? "Recover your account" : "Welcome back";
    return (
      <div className="auth-page">
        <div className="auth-art">
          <div className="brand"><div className="brand-mark"><Trophy size={20} /></div><span>BIDROOM<span className="brand-dot">.</span></span></div>
          <div className="art-copy">
            <span className="eyebrow"><span className="live-dot" /> THE AUCTION IS YOURS</span>
            <h1>Build a team<br />worth <em>cheering for.</em></h1>
            <p>Your room. Your strategy. Your shot at the trophy.</p>
            <div className="art-stat"><span className="stat-icon"><Users size={17} /></span><span><b>Pick your squad</b><small>Live auctions, real-time bids</small></span><ArrowRight size={17} /></div>
          </div>
          <div className="art-footer"><span>IPL AUCTION SIMULATOR</span><span>MAKE EVERY BID COUNT</span></div>
        </div>
        <main className="auth-panel">
          <div className="auth-form-wrap">
            <div className="mobile-brand"><div className="brand-mark"><Trophy size={20} /></div><b>BIDROOM<span className="brand-dot">.</span></b></div>
            <span className="eyebrow muted-eyebrow">{authMode === "register" ? "NEW MANAGER" : authMode === "recover" ? "ACCOUNT ACCESS" : "MANAGER LOGIN"}</span>
            <h2>{title}</h2>
            <p className="form-subtitle">{authMode === "recover" ? "Use the recovery code shown when you registered." : authMode === "guest" ? "Guest identities are temporary and do not have friends or a persistent profile." : authMode === "register" ? "Username and password are all you need to get started." : "Sign in to pick up where you left off."}</p>
            <form onSubmit={authenticate} className="auth-form">
              {authMode === "recover" ? <>
                <label>Username<input name="username" required autoComplete="username" /></label>
                <label>Recovery code<input name="recoveryCode" required autoComplete="off" /></label>
                <label>New password<input name="newPassword" type="password" minLength={10} required autoComplete="new-password" /></label>
              </> : <>
                {authMode === "guest" && <label>Guest name<input name="username" minLength={2} maxLength={24} placeholder="e.g. Alex" autoComplete="nickname" /></label>}
                {authMode !== "guest" && <label>Username<input name="username" required autoComplete="username" minLength={3} maxLength={20} /></label>}
                {authMode !== "guest" && <label>Password<input name="password" type="password" required minLength={authMode === "register" ? 10 : 1} autoComplete={authMode === "register" ? "new-password" : "current-password"} /></label>}
              </>}
              {authMode === "register" && <p className="inline-hint"><ShieldCheck size={15} /> Passwords are securely hashed. Your recovery code is shown once at signup; losing both it and your password means this account cannot be recovered.</p>}
              {authMode === "guest" && <p className="inline-hint"><CircleHelp size={15} /> You can join any room using its invite code.</p>}
              {error && <div className="alert error-alert">{error}</div>}
              {notice && <div className="alert success-alert">{notice}</div>}
              <button className="button primary wide" disabled={busy}>{busy ? "Please wait…" : authMode === "recover" ? "Reset password" : authMode === "guest" ? "Continue as guest" : authMode === "register" ? "Create account" : "Sign in"} <ArrowRight size={17} /></button>
            </form>
            <div className="auth-links">
              {authMode === "login" && <><button onClick={() => setAuthMode("recover")}>Forgot password?</button><span>·</span><button onClick={() => setAuthMode("guest")}>Continue as guest</button></>}
              {authMode !== "login" && <button onClick={() => { setAuthMode("login"); setError(""); setNotice(""); }}>Back to sign in</button>}
              {authMode === "login" && <p>New to the auction? <button onClick={() => setAuthMode("register")}>Create an account</button></p>}
            </div>
          </div>
          <span className="auth-legal">By continuing, you agree to play fair and have fun.</span>
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <button className="brand header-brand" onClick={() => { setPage("home"); setRoom(null); setRoomLocation(); }}><span className="brand-mark"><Trophy size={18} /></span><span>BIDROOM<span className="brand-dot">.</span></span></button>
        <button className="mobile-menu-button" onClick={() => setMobileMenu(!mobileMenu)} aria-label="Toggle navigation">{mobileMenu ? <X /> : <Menu />}</button>
        <nav className={mobileMenu ? "nav-links nav-open" : "nav-links"}>
          <button className={page === "home" ? "nav-item active" : "nav-item"} onClick={() => { setPage("home"); setRoom(null); setRoomLocation(); setMobileMenu(false); }}>Play</button>
          {!identity.guest && <button className={page === "friends" ? "nav-item active" : "nav-item"} onClick={() => { setPage("friends"); setRoom(null); setRoomLocation(); setMobileMenu(false); }}>Friends <span className="nav-count">{friends.incoming.length}</span></button>}
        </nav>
        <div className="user-area">
          {identity.guest && <span className="guest-pill">GUEST · TEMPORARY</span>}
          <div className="user-avatar">{identity.username.slice(0, 1).toUpperCase()}</div>
          <span className="username">{identity.username}</span>
          <button className="icon-button" onClick={signOut} title="Sign out"><LogOut size={17} /></button>
        </div>
      </header>
      <main className="main-content">
        {(error || notice) && <div className={`toast ${error ? "toast-error" : ""}`} role="status">{error ? <X size={16} /> : <Check size={16} />}{error || notice}<button onClick={() => { setError(""); setNotice(""); }} aria-label="Dismiss"><X size={15} /></button></div>}

        {page === "home" && !room && <section className="home-layout">
          <div className="hero-panel">
            <div className="hero-copy"><span className="eyebrow"><span className="live-dot" /> AUCTION SEASON IS HERE</span><h1>Every great team<br />starts with <em>one bid.</em></h1><p>Get your people together, build your dream squad, and let the auction begin.</p>
              <div className="hero-actions"><button className="button primary" disabled={busy} onClick={() => openRoom("", true)}><Plus size={18} /> Create a room</button><span className="hero-or">or</span><form className="join-form" onSubmit={(event) => { event.preventDefault(); openRoom(joinCode); }}><input aria-label="Room code" placeholder="Enter room code" value={joinCode} onChange={(event) => setJoinCode(event.target.value)} /><button className="button ghost" disabled={busy}>Join <ArrowRight size={16} /></button></form></div>
            </div>
            <div className="hero-illustration"><div className="orbit orbit-one"></div><div className="orbit orbit-two"></div><div className="ball"><span /></div><div className="orbit-label"><span>YOUR</span><b>AUCTION</b></div><div className="floating-card"><Sparkles size={16} /><span>YOUR SQUAD<br /><b>YOUR CALL</b></span></div></div>
            <div className="hero-bottom"><span><span className="live-dot" /> LIVE BIDDING</span><span>10 PLAYER SEATS + SPECTATORS</span><span>YOUR OWN RULES</span></div>
          </div>
          <div className="home-grid">
            <section className="panel quick-panel"><div className="section-heading"><span className="heading-icon"><Users size={17} /></span><div><h2>Room invites</h2><p>Jump into an auction you were invited to.</p></div></div>
              {invites.length ? invites.map((invite) => <div className="invite-row" key={invite.id}><div><b>Room {invite.roomCode}</b><small>Invitation waiting</small></div><button className="button small primary" onClick={async () => { const result = await run(() => request<{ room: Room }>(`/invites/${invite.id}/accept`, { method: "POST", body: "{}" })); if (result) { setRoom(result.room); setTournamentPrompt(""); setPage("room"); setRoomLocation(result.room.code); } }}>Join room</button></div>) : <div className="empty-mini"><Bell size={18} /><span>No invites yet.</span></div>}
            </section>
            <section className="panel quick-panel"><div className="section-heading"><span className="heading-icon coral-icon"><Heart size={17} /></span><div><h2>Bring your friends</h2><p>Auctions are better with familiar rivals.</p></div></div>
              {identity.guest ? <div className="empty-mini"><CircleHelp size={17} /><span>Friend features are for registered accounts.</span></div> : <><div className="mini-friend-list">{friends.friends.slice(0, 3).map((friend) => <div className="friend-row compact" key={friend.id}><span className="user-avatar small-avatar">{friend.username[0].toUpperCase()}</span><b>{friend.username}</b><button className="text-button" onClick={() => { setPage("friends"); setInviteName(friend.username); }}>Invite</button></div>)}{friends.friends.length === 0 && <div className="empty-mini"><span>Your friends will appear here.</span><button className="text-button" onClick={() => setPage("friends")}>Find friends</button></div>}</div><button className="button outline wide" onClick={() => setPage("friends")}><Search size={16} /> Search players</button></>}
            </section>
          </div>
        </section>}

        {page === "friends" && !room && <section className="friends-page">
          <div className="page-title"><div><span className="eyebrow muted-eyebrow">YOUR CIRCLE</span><h1>Friends & invites</h1><p>Find managers, build your circle, and invite them into the room.</p></div></div>
          <div className="friends-grid">
            <section className="panel friends-search"><div className="section-heading"><span className="heading-icon"><Search size={17} /></span><div><h2>Find a manager</h2><p>Search registered accounts by username.</p></div></div>
              <form className="search-form" onSubmit={searchFriends}><input value={friendQuery} onChange={(event) => setFriendQuery(event.target.value)} placeholder="Search username…" /><button className="button primary" disabled={busy}><Search size={15} /> Search</button></form>
              {friendResults.map((person) => <div className="friend-row" key={person.id}><span className="user-avatar small-avatar">{person.username[0].toUpperCase()}</span><b>{person.username}</b><button className="button outline small" onClick={() => sendFriendRequest(person.username)}>Add friend <Plus size={14} /></button></div>)}
              {friendQuery && friendResults.length === 0 && <p className="muted small-text">Search results will appear here.</p>}
            </section>
            <section className="panel"><div className="section-heading"><span className="heading-icon coral-icon"><Heart size={17} /></span><div><h2>Your friends <span className="count-badge">{friends.friends.length}</span></h2><p>Invite a friend straight to your room.</p></div></div>
              <input className="friend-filter" value={friendListQuery} onChange={(event) => setFriendListQuery(event.target.value)} placeholder="Search your friends…" aria-label="Search your friends" />
              {!room && <input className="friend-filter" value={friendsRoomCode} onChange={(event) => setFriendsRoomCode(event.target.value)} placeholder="Room code to invite into" aria-label="Room code to invite into" />}
              {friends.friends.filter((friend) => friend.username.toLowerCase().includes(friendListQuery.toLowerCase())).map((friend) => <div className="friend-row" key={friend.id}><span className="user-avatar small-avatar">{friend.username[0].toUpperCase()}</span><b>{friend.username}</b><button className="text-button" onClick={() => inviteFriend(friend.username)}>Invite to room <ArrowRight size={14} /></button></div>)}
              {!friends.friends.length && <div className="empty-state"><Users size={23} /><p>No friends yet</p><small>Search for a username to send a request.</small></div>}
              {friends.friends.length > 0 && !friends.friends.some((friend) => friend.username.toLowerCase().includes(friendListQuery.toLowerCase())) && <div className="empty-mini">No friends match that search.</div>}
            </section>
            <section className="panel"><div className="section-heading"><span className="heading-icon"><Bell size={17} /></span><div><h2>Incoming requests <span className="count-badge">{friends.incoming.length}</span></h2><p>Accept or decline requests.</p></div></div>
              {friends.incoming.map((item) => <div className="friend-row" key={item.id}><span className="user-avatar small-avatar">{item.username[0].toUpperCase()}</span><b>{item.username}</b><div className="row-actions"><button className="icon-button good" aria-label="Accept" onClick={() => respondRequest(item.id, "accept")}><Check size={16} /></button><button className="icon-button" aria-label="Decline" onClick={() => respondRequest(item.id, "decline")}><X size={16} /></button></div></div>)}
              {!friends.incoming.length && <div className="empty-state"><Bell size={23} /><p>All caught up</p><small>New friend requests will appear here.</small></div>}
            </section>
            <section className="panel"><div className="section-heading"><span className="heading-icon"><ArrowRight size={17} /></span><div><h2>Sent requests</h2><p>Revoke a request any time.</p></div></div>
              {friends.outgoing.map((item) => <div className="friend-row" key={item.id}><span className="user-avatar small-avatar">{item.username[0].toUpperCase()}</span><b>{item.username}</b><button className="text-button danger-text" onClick={() => respondRequest(item.id, "revoke")}>Revoke</button></div>)}
              {!friends.outgoing.length && <div className="empty-state"><p>No pending requests.</p></div>}
            </section>
          </div>
        </section>}

        {page === "room" && room && <section className="room-page">
          <div className="room-header">
            <button className="back-button" onClick={() => { setPage("home"); setRoom(null); setRoomLocation(); }}><ArrowLeft size={16} /> Lobby</button>
            <div className="room-heading"><span className="eyebrow muted-eyebrow">PRIVATE AUCTION ROOM</span><h1>{room.code}<button className="icon-button copy-button" title="Copy invite link" onClick={copyRoomLink}><Copy size={15} /></button></h1></div>
            <div className="room-state"><span className={`connection-dot ${socketStatus}`} />{socketStatus === "connected" ? "Live updates on" : socketStatus === "connecting" ? "Reconnecting…" : "Offline — reconnecting"}</div>
          </div>
          <div className="room-tabs">
            <span className={room.phase === "lobby" ? "step active" : "step done"}>01 <b>Lobby</b></span><span className="step-line" /><span className={room.phase === "auction" ? "step active" : ["squads", "complete"].includes(room.phase) ? "step done" : "step"}>02 <b>Auction</b></span><span className="step-line" /><span className={room.phase === "squads" ? "step active" : room.phase === "complete" ? "step done" : "step"}>03 <b>Squads</b></span><span className="step-line" /><span className={room.phase === "complete" ? "step active" : "step"}>04 <b>Export</b></span>
          </div>

          {room.phase !== "lobby" && <section className="panel room-members-panel">
            <div className="section-heading"><span className="heading-icon"><Users size={17} /></span><div><h2>Room members <span className="count-badge">{playerCount}/10 players</span></h2><p>{room.participants.length - playerCount} spectator{room.participants.length - playerCount === 1 ? "" : "s"} · spectators receive live updates but cannot bid or manage teams.</p></div></div>
            <div className="room-member-list">{room.participants.map((person) => <div className="participant-row" key={person.userId}><span className="user-avatar small-avatar">{person.username[0].toUpperCase()}</span><div><b>{person.username}</b><small>{(person.seatRole ?? "player") === "player" ? person.team?.name ?? "Choosing a team" : person.team?.name ? `${person.team.name} · spectator` : person.formerTeamId ? "Spectating former team" : "Spectator"}{person.guest ? " · Guest" : ""}</small></div>{person.userId === room.hostId && <span className="host-label"><Crown size={13} /> HOST</span>}{host && person.userId !== room.hostId && (person.seatRole ?? "player") === "player" && room.phase === "auction" && <button className="text-button danger-text" disabled={busy} onClick={() => removeParticipant(person.userId, person.username)}>Remove</button>}{host && person.userId !== room.hostId && (person.seatRole ?? "player") === "spectator" && playerCount < 10 && Boolean(person.team || person.formerTeamId) && <button className="text-button" disabled={busy} onClick={() => promoteParticipant(person.userId)}>Promote</button>}</div>)}</div>
            {ownParticipant?.seatRole === "spectator" && <div className="spectator-notice"><p>You are watching live as a spectator. Your previous team{watchedTeam ? `, ${watchedTeam.name},` : ""} is preserved; if a player seat opens, you can take it and continue from its current squad and purse.</p>{playerCount < 10 && (ownParticipant.team || ownParticipant.formerTeamId || vacatedTeamAvailable) && <button className="button outline small" disabled={busy} onClick={() => actionRoom("/seat/claim")}>Take player seat <ArrowRight size={14} /></button>}</div>}
          </section>}

          {room.phase === "lobby" && <div className="lobby-grid">
            <div className="lobby-main">
              {(ownParticipant?.seatRole ?? "player") === "player" ? <section className="panel team-choice"><div className="section-heading"><span className="heading-icon"><Trophy size={17} /></span><div><h2>Choose your team</h2><p>Pick an IPL franchise identity or make one your own.</p></div></div>
                <div className="franchise-grid">{franchises.map((franchise, index) => <button key={franchise} className={`franchise-chip ${ownTeam?.name === franchise ? "selected" : ""}`} onClick={() => chooseTeam(franchise)}><span className={`team-initial team-color-${index % 5}`}>{franchise.split(" ").map((word) => word[0]).join("").slice(0, 2)}</span><span>{franchise}</span>{ownTeam?.name === franchise && <Check size={15} />}</button>)}</div>
                <div className="custom-team-row"><input value={customTeam} onChange={(event) => setCustomTeam(event.target.value)} placeholder="Or enter a custom team name" maxLength={32} /><button className="button outline small" disabled={!customTeam.trim()} onClick={() => chooseTeam(customTeam.trim())}>Use custom name</button></div>
              </section> : <section className="panel spectator-notice"><h2>You’re in as a spectator</h2><p>{watchedTeam ? `Your team ${watchedTeam.name} is preserved. ` : ""}You can watch the room live. If a player seat opens, take it and continue with its current squad and purse.</p>{playerCount < 10 && <button className="button outline small" disabled={busy} onClick={() => actionRoom("/seat/claim")}>Take player seat <ArrowRight size={14} /></button>}</section>}
              {host && <section className="panel"><div className="section-heading"><span className="heading-icon"><Wallet size={17} /></span><div><h2>Player pool</h2><p>Import a CSV and review it before the auction.</p></div></div>
                <div className="file-import"><label className="file-picker"><input type="file" accept=".csv,text/csv" onChange={(event) => setPlayerFile(event.target.files?.[0] ?? null)} /><FileText size={17} /><span>{playerFile?.name ?? room.playerSource ?? "Choose player CSV"}</span><ChevronDown size={15} /></label><button className="button outline" disabled={!playerFile || busy} onClick={() => importPool()}>Import CSV</button><button className="button outline" disabled={busy} onClick={() => importPool(new File([samplePlayersCsv], "sample-players.csv", { type: "text/csv" }))}>Use sample pool</button></div>
                <p className="helper-text">Columns: name, role, capStatus (Capped/Uncapped), status (Indian/Overseas), basePrice in lakhs.</p>
                {rowErrors.length > 0 && <div className="alert error-alert row-errors">{rowErrors.map((message) => <div key={message}>{message}</div>)}</div>}
                {room.players.length > 0 && <div className="pool-summary"><b>{room.players.length} players loaded</b><span>Source: {room.playerSource ?? "manual pool"}</span><div className="pool-table">{room.players.map((player) => <div key={player.id}><span>{player.name}</span><small>{player.capStatus} · {player.role} · {player.status}</small><b>{money(player.basePrice)}</b><button className="text-button" onClick={() => { setEditingPlayer(player); setPlayerDraft({ name: player.name, role: player.role, capStatus: player.capStatus, status: player.status, basePrice: player.basePrice }); }}>Edit</button></div>)}</div><div className="pool-actions">{!identity.guest && <button className="button outline small" onClick={async () => { const result = await run(() => request<{ room: Room; poolId: string }>(`/rooms/${room.code}/player-pool`, { method: "PUT", body: "{}" }), "Reusable player pool saved."); if (result) { setRoom(result.room); setSelectedPoolId(result.poolId); loadFriends().catch(() => undefined); } }}>Save reusable pool</button>}{identity.guest && <small>Guest player pools are temporary and cannot be reused.</small>}</div></div>}
                {!identity.guest && savedPools.length > 0 && <div className="saved-pools"><label>Reuse a saved pool<select value={selectedPoolId} onChange={async (event) => { const poolId = event.target.value; setSelectedPoolId(poolId); if (poolId) { const result = await actionRoom(`/player-pools/${poolId}`); if (result?.room) setRoom(result.room); } }}><option value="">Choose saved pool…</option>{savedPools.map((pool) => <option value={pool.id} key={pool.id}>{pool.name} · {pool.playerCount} players</option>)}</select></label></div>}
                {editingPlayer && <div className="player-edit-form"><b>Edit player</b><div><input aria-label="Player name" value={playerDraft.name} onChange={(event) => setPlayerDraft({ ...playerDraft, name: event.target.value })} /><input aria-label="Player role" value={playerDraft.role} onChange={(event) => setPlayerDraft({ ...playerDraft, role: event.target.value })} /><select aria-label="Cap status" value={playerDraft.capStatus} onChange={(event) => setPlayerDraft({ ...playerDraft, capStatus: event.target.value as Player["capStatus"] })}><option>Capped</option><option>Uncapped</option><option>Unclassified</option></select><select aria-label="Player status" value={playerDraft.status} onChange={(event) => setPlayerDraft({ ...playerDraft, status: event.target.value as Player["status"] })}><option>Indian</option><option>Overseas</option></select><input aria-label="Base price in lakhs" type="number" min={0} value={playerDraft.basePrice} onChange={(event) => setPlayerDraft({ ...playerDraft, basePrice: Number(event.target.value) })} /></div><button className="button outline small" onClick={async () => { const result = await run(() => request<{ room: Room }>(`/rooms/${room.code}/players/${editingPlayer.id}`, { method: "PUT", body: JSON.stringify(playerDraft) }), "Player updated."); if (result) { setRoom(result.room); setEditingPlayer(null); } }}>Save player</button><button className="text-button" onClick={() => setEditingPlayer(null)}>Cancel</button></div>}
              </section>}
            </div>
            <aside className="lobby-side">
              <section className="panel participants-panel"><div className="section-heading"><span className="heading-icon"><Users size={17} /></span><div><h2>Players <span className="count-badge">{playerCount}/10</span></h2><p>{room.participants.length - playerCount} spectators · spectators can watch live.</p></div></div>
                {room.participants.map((person) => <div className="participant-row" key={person.userId}><span className="user-avatar small-avatar">{person.username[0].toUpperCase()}</span><div><b>{person.username}</b><small>{(person.seatRole ?? "player") === "player" ? person.team?.name ?? "Choosing a team" : person.team?.name ? `${person.team.name} · spectator` : person.formerTeamId ? "Spectating former team" : "Spectator"}{person.guest ? " · Guest" : ""}</small></div>{person.userId === room.hostId && <span className="host-label"><Crown size={13} /> HOST</span>}{host && person.userId !== room.hostId && (person.seatRole ?? "player") === "player" && <button className="text-button danger-text" disabled={busy} onClick={() => removeParticipant(person.userId, person.username)}>Remove</button>}{host && person.userId !== room.hostId && (person.seatRole ?? "player") === "spectator" && playerCount < 10 && (room.phase === "lobby" || person.team || person.formerTeamId || vacatedTeamAvailable) && <button className="text-button" disabled={busy} onClick={() => promoteParticipant(person.userId)}>Promote</button>}</div>)}
                {ownParticipant?.seatRole === "spectator" && <div className="spectator-notice"><p>{watchedTeam ? `Your team ${watchedTeam.name} is preserved. ` : ""}You can watch live. Take a player seat when one is available.</p>{playerCount < 10 && (room.phase === "lobby" || ownParticipant.team || ownParticipant.formerTeamId || vacatedTeamAvailable) && <button className="button outline small" disabled={busy} onClick={() => actionRoom("/seat/claim")}>Take player seat</button>}</div>}
                <div className="invite-controls"><button className="button outline wide" onClick={copyRoomLink}><Copy size={15} /> Copy room link</button>{!identity.guest && <form className="invite-form" onSubmit={(event) => { event.preventDefault(); if (inviteName) sendRoomInvite(inviteName); }}><input value={inviteName} onChange={(event) => setInviteName(event.target.value)} placeholder="Invite by username" /><button className="button ghost small" disabled={!inviteName}><Plus size={14} /></button></form>}</div>
                {!identity.guest && friends.friends.length > 0 && <div className="friend-invite-list"><small>YOUR FRIENDS</small>{friends.friends.map((friend) => <button key={friend.id} onClick={() => sendRoomInvite(friend.username)}><span>{friend.username}</span><Plus size={14} /></button>)}</div>}
              </section>
              <section className="panel settings-panel"><div className="section-heading"><span className="heading-icon"><ShieldCheck size={17} /></span><div><h2>Room settings</h2><p>{host ? "Configure before the first bid." : "Set by the room host."}</p></div></div>
                {host ? <form onSubmit={saveSettings} className="settings-form">
                  <label>Minimum squad<input type="number" min={11} max={25} value={settings.minSquadSize} onChange={(event) => setSettings({ ...settings, minSquadSize: Number(event.target.value) })} /></label>
                  <label>Maximum squad<input type="number" min={settings.minSquadSize} max={25} value={settings.maxSquadSize} onChange={(event) => setSettings({ ...settings, maxSquadSize: Number(event.target.value) })} /></label>
                  <label>Team purse <small>(lakhs)</small><input type="number" min={1} value={settings.purse} onChange={(event) => setSettings({ ...settings, purse: Number(event.target.value) })} /></label>
                  <label>Bid timer <small>(seconds, minimum 10)</small><input type="number" min={10} max={180} value={settings.timerSeconds} onChange={(event) => setSettings({ ...settings, timerSeconds: Number(event.target.value) })} /></label>
                  <label>Players per role set<select value={settings.auctionSetSize} onChange={(event) => setSettings({ ...settings, auctionSetSize: Number(event.target.value) as 10 | 15 | 20 })}><option value={10}>10 players</option><option value={15}>15 players</option><option value={20}>20 players (default)</option></select></label>
                  <div className="auction-role-order"><b>Role order within each capped/uncapped segment</b>{settings.auctionRoleOrder.map((role, index) => <div key={role}><span>{index + 1}. {role}</span><div><button type="button" className="icon-button" aria-label={`Move ${role} up`} title="Move up" disabled={index === 0} onClick={() => setSettings((current) => { const order = [...current.auctionRoleOrder]; [order[index - 1], order[index]] = [order[index], order[index - 1]]; return { ...current, auctionRoleOrder: order }; })}><ArrowUp size={14} /></button><button type="button" className="icon-button" aria-label={`Move ${role} down`} title="Move down" disabled={index === settings.auctionRoleOrder.length - 1} onClick={() => setSettings((current) => { const order = [...current.auctionRoleOrder]; [order[index], order[index + 1]] = [order[index + 1], order[index]]; return { ...current, auctionRoleOrder: order }; })}><ArrowDown size={14} /></button></div></div>)}</div>
                  <label className="check-label"><input type="checkbox" checked={settings.allowDuplicateTeams} onChange={(event) => setSettings({ ...settings, allowDuplicateTeams: event.target.checked })} /> Allow duplicate team names</label>
                  <div className="bid-tier-editor">{settings.bidTiers.map((tier, index) => {
                    const previous = index > 0 ? settings.bidTiers[index - 1].below : null;
                    const label = tier.below === null ? "₹5Cr+" : previous === null ? `Under ₹${tier.below / 100}Cr` : `₹${previous / 100}–${tier.below / 100}Cr`;
                    return <label key={index}>{label}<input type="number" min={1} value={tier.increment} onChange={(event) => setTierIncrement(index, Number(event.target.value))} /><small>lakhs per bid</small></label>;
                  })}</div>
                  <div className="bid-rule-note"><CircleHelp size={14} /><span>IPL-style default tiers are configurable per room; bids step up based on the current price. All prices are lakhs.</span></div>
                  <button className="button outline wide" disabled={busy}>Save settings</button>
                </form> : <div className="settings-readonly"><div><span>Squad size</span><b>{room.settings.minSquadSize}–{room.settings.maxSquadSize}</b></div><div><span>Starting purse</span><b>{money(room.settings.purse)}</b></div><div><span>Bid timer</span><b>{room.settings.timerSeconds}s</b></div><div><span>Players per role set</span><b>{room.settings.auctionSetSize}</b></div><div><span>Role order</span><b>{room.settings.auctionRoleOrder.join(" · ")}</b></div><div><span>Bid increment</span><b>Tiered IPL-style</b></div></div>}
              </section>
              <button className="button primary wide start-button" disabled={!host || !ownTeam || room.participants.some((person) => (person.seatRole ?? "player") === "player" && !person.team) || room.players.length === 0 || busy} onClick={() => actionRoom("/start")}>Start auction <ArrowRight size={17} /></button>
              {!room.players.length && host && <p className="center-note">Import a player list to get started.</p>}
            </aside>
          </div>}

          {room.phase === "auction" && <div className="auction-layout">
            <div className="auction-main">
              <div className="auction-overline"><span><span className="live-dot" /> LIVE AUCTION</span><span>PLAYER {room.players.filter((player) => ["sold", "unsold"].includes(player.state)).length + 1} OF {room.players.length}<button className="sound-toggle" onClick={toggleAuctionSound} aria-label={soundEnabled ? "Mute auction sounds" : "Enable auction sounds"} title={soundEnabled ? "Mute auction sounds" : "Enable auction sounds"}>{soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}</button></span></div>
              <section className="current-player-card">
                <div className={`auction-feedback-slot ${auctionResult ? `feedback-${auctionResult.kind} ${auctionResult.isMine ? "feedback-mine" : ""}` : "feedback-empty"}`} role="status" aria-live="assertive">{auctionResult && <><strong>{auctionResult.kind === "pending" ? "SUBMITTING BID" : auctionResult.kind === "bid" ? "BID PLACED" : auctionResult.kind === "unsold" ? "UNSOLD" : auctionResult.isMine ? "SOLD TO YOUR TEAM" : "SOLD"}</strong><span>{auctionResult.playerName}{auctionResult.kind === "pending" ? ` · Sending ${money(auctionResult.amount ?? 0)} for validation` : auctionResult.kind === "sold" ? ` · ${auctionResult.isMine ? "Your team" : auctionResult.teamName ?? "Another team"} · ${money(auctionResult.amount ?? 0)}` : auctionResult.kind === "bid" ? ` · Leading buyer: ${auctionResult.teamName ?? "Your team"} · ${money(auctionResult.amount ?? 0)}` : " · No winning bid"}</span></>}</div>
                <div className="player-tag">{currentSet?.toUpperCase() ?? "PLAYER SET"} SET <span>·</span> {currentPlayer?.role ?? "PLAYER"} <span>·</span> {currentPlayer?.status?.toUpperCase() ?? "—"}</div>
                <h2>{currentPlayer?.name ?? "Waiting for next player"}</h2>
                <div className="base-price">BASE PRICE <b>{currentPlayer ? money(currentPlayer.basePrice) : "—"}</b></div>
                <div className="auction-divider" />
                <div className="bid-display"><div><small>{bidPending ? "BID BEING SUBMITTED" : "CURRENT BID"}</small><strong>{money(pendingBidAmount ?? room.currentBid)}</strong><span>{bidPending ? "Awaiting server confirmation" : room.currentBidder ? `Leading buyer: ${room.participants.find((person) => person.team?.id === room.currentBidder)?.team?.name ?? "Team"}` : "No bids yet"}</span></div><AuctionCountdown endsAt={room.endsAt} /></div>
                <button className="button bid-button" disabled={!ownTeam || !currentPlayer || busy || bidPending || ownTeam.locked || ownTeam.squad.length >= room.settings.maxSquadSize || room.currentBidder === ownTeam.id} onClick={placeBid}><span>{bidPending ? "Placing bid" : room.currentBidder === ownTeam?.id ? "Your team is leading" : "Place bid"}</span><b>{room.currentBidder === ownTeam?.id ? "Waiting" : money(nextBid(room))}</b>{bidPending ? <LoaderCircle className="bid-spinner" size={19} /> : <ArrowRight size={19} />}</button>
                {room.currentBidder === ownTeam?.id && <p className="bid-turn-note" role="status">Your bid is leading. You can bid again after another team raises the offer.</p>}
                {!ownTeam && <p className="center-note">{ownParticipant?.seatRole === "spectator" ? "You are watching live as a spectator; reclaim a player seat to bid." : "Choose a team before bidding."}</p>}
                {ownTeam && <div className="bid-guardrails"><span><Wallet size={13} /> Purse {money(ownTeam.purse)}</span><span><Users size={13} /> {ownTeam.squad.length}/{room.settings.maxSquadSize} players</span><span>Overseas {ownTeam.squad.filter((player) => player.status === "Overseas").length}/6</span></div>}
              </section>
              {host && <button className="button end-button" disabled={busy} onClick={() => { if (window.confirm("End the auction now? An active top bid will be recorded as sold.")) actionRoom("/end"); }}>End auction <X size={15} /></button>}
            </div>
            <aside className="auction-sidebar">
              <section className="panel team-purse-panel"><div className="section-heading"><span className="heading-icon"><Wallet size={17} /></span><div><h2>Team purses</h2><p>Current purse and squad sizes.</p></div></div>
                {room.participants.filter((person) => (person.seatRole ?? "player") === "player" && person.team).map((person) => <div className="purse-row" key={person.team!.id}><div className="purse-team-name"><span className="team-initial small-team-initial">{person.team!.name.slice(0, 2).toUpperCase()}</span><div><b>{person.team!.name}</b><small>{person.team!.squad.length}/{room.settings.maxSquadSize} players</small></div></div><div className="purse-amount"><b>{money(person.team!.purse)}</b><div className="purse-bar"><span style={{ width: `${Math.min(100, (person.team!.purse / room.settings.purse) * 100)}%` }} /></div></div></div>)}
              </section>
              <section className="panel auction-queue-panel"><div className="section-heading"><span className="heading-icon"><Users size={17} /></span><div><h2>Coming up: {currentSet ?? "Next"}</h2><p>Random order within this player set.</p></div></div>
                <div className="auction-list">{upcomingPlayers.map((player, index) => <div className="auction-list-row" key={player.id}><span className="queue-number">{String(index + 1).padStart(2, "0")}</span><div><b>{player.name}</b><small>{player.capStatus} · {player.role} · {player.status}</small></div><strong>{money(player.basePrice)}</strong></div>)}{upcomingPlayers.length === 0 && <div className="empty-mini">No more players in this set.</div>}</div>
              </section>
              <section className="panel recent-players"><div className="section-heading"><span className="heading-icon"><Trophy size={17} /></span><div><h2>Sold &amp; unsold</h2><p>All completed player results · {auctionResults.length}</p></div></div>
                <div className="auction-list history-list">{auctionResults.map((player) => <div className="auction-list-row" key={player.id}><span className={`result-mark ${player.state}`}>{player.state === "sold" ? "SOLD" : "UNSOLD"}</span><div><b>{player.name}</b><small>{player.state === "sold" ? `Bought by ${room.participants.find((person) => person.team?.id === player.soldTo)?.team?.name ?? "Team"}` : "No winning bid"}</small></div><strong className={player.state === "unsold" ? "result-unsold" : ""}>{player.state === "sold" ? money(player.soldPrice ?? 0) : "—"}</strong></div>)}{auctionResults.length === 0 && <div className="empty-mini">No auction results yet.</div>}</div>
              </section>
              {host && <button className="button outline wide" onClick={() => refreshRoom().catch((caught) => setError(caught.message))}>Refresh room state</button>}
            </aside>
          </div>}

          {room.phase === "squads" && <>
            {room.trades.filter((trade) => trade.status === "pending" && (room.participants.find((person) => person.team?.id === trade.fromTeamId)?.userId === identity?.id || room.participants.find((person) => person.team?.id === trade.toTeamId)?.userId === identity?.id)).map((trade, index) => {
              const from = room.participants.find((person) => person.team?.id === trade.fromTeamId);
              const to = room.participants.find((person) => person.team?.id === trade.toTeamId);
              const tradeIndex = room.trades.indexOf(trade);
              const hasAccepted = trade.acceptedBy.includes(identity?.id ?? "");
              const canRespond = !from?.team?.locked && !to?.team?.locked;
              return <section className="panel incoming-trade" key={`${trade.fromTeamId}-${tradeIndex}`}><div className="section-heading"><span className="heading-icon coral-icon"><ArrowRight size={17} /></span><div><h2>Trade offer</h2><p>{from?.team?.name} offers one player to {to?.team?.name}.</p></div></div><div className="incoming-trade-body"><b>{room.players.find((player) => player.id === trade.offeredPlayerId)?.name ?? "Offered player"} ↔ {room.players.find((player) => player.id === trade.requestedPlayerId)?.name ?? "Requested player"}</b><div className="row-actions">{!hasAccepted && <button className="button primary small" disabled={busy || !canRespond} onClick={() => actionRoom(`/trades/${tradeIndex}/respond`, "POST", { action: "accept" }, "Your approval is recorded.")}><Check size={14} />Accept</button>}<button className="button outline small" disabled={busy} onClick={() => actionRoom(`/trades/${tradeIndex}/respond`, "POST", { action: "decline" }, "Trade rejected.")}><X size={14} />Reject</button></div></div>{hasAccepted && <small>Waiting for the other manager to accept.</small>}</section>;
            })}
            <div className="squads-layout">
            <div className="squad-main">
              <section className="panel xi-panel"><div className="section-heading"><span className="heading-icon"><Trophy size={17} /></span><div><h2>Build your playing XI</h2><p>Select exactly 11 players. Maximum 4 overseas players.</p></div></div>
                {!ownTeam ? <div className="empty-state"><p>{ownParticipant?.seatRole === "spectator" ? `You are a spectator${watchedTeam ? ` watching ${watchedTeam.name}` : ""}. Your team state is preserved; reclaim a player seat to manage it.` : "You don't have a team in this room."}</p></div> : <>
                  <div className="xi-counter"><div><b>{selectedXI.length} <span>/ 11</span></b><small>PLAYERS SELECTED</small></div><div><b>{ownTeam.squad.filter((player) => selectedXI.includes(player.id) && player.status === "Overseas").length}<span>/ 4</span></b><small>OVERSEAS PLAYERS</small></div><div><b>{ownTeam.squad.length}<span> / {room.settings.maxSquadSize}</span></b><small>SQUAD SIZE</small></div></div>
                  <div className="xi-player-list">{ownTeam.squad.map((player) => <label className={`xi-player ${selectedXI.includes(player.id) ? "xi-selected" : ""}`} key={player.id}><input type="checkbox" checked={selectedXI.includes(player.id)} disabled={ownTeam.locked || (player.status === "Overseas" && !selectedXI.includes(player.id) && ownTeam.squad.filter((p) => selectedXI.includes(p.id) && p.status === "Overseas").length >= 4)} onChange={(event) => setSelectedXI(event.target.checked ? [...selectedXI, player.id] : selectedXI.filter((id) => id !== player.id))} /><span className="xi-check">{selectedXI.includes(player.id) && <Check size={14} />}</span><div><b>{player.name}</b><small>{player.role} · {player.status}</small></div><strong>{money(player.soldPrice ?? 0)}</strong></label>)}</div>
                  <div className="xi-actions"><button className="button outline" disabled={ownTeam.locked || busy} onClick={() => actionRoom("/xi", "PUT", { playerIds: selectedXI })}>Save XI</button><button className="button primary" disabled={ownTeam.locked || selectedXI.length !== 11 || busy} onClick={() => actionRoom("/xi", "PUT", { playerIds: selectedXI }).then(() => actionRoom("/lock"))}>{ownTeam.locked ? "Team locked" : "Lock team & XI"} <ShieldCheck size={16} /></button></div>
                  {ownTeam.locked && <div className="alert success-alert"><Check size={15} /> Your team and playing XI are locked.</div>}
                </>}
              </section>
              <section className="panel trade-panel"><div className="section-heading"><span className="heading-icon coral-icon"><ArrowRight size={17} /></span><div><h2>Player-for-player trades</h2><p>Both managers must accept. Competing offers close when a player is traded.</p></div></div>
                {ownTeam?.locked ? <p className="helper-text">Your team is locked; trades are no longer available.</p> : <div className="trade-form">
                  <label>Trade with<select value={tradeTarget} onChange={(event) => setTradeTarget(event.target.value)}><option value="">Choose team…</option>{room.participants.filter((person) => (person.seatRole ?? "player") === "player" && person.team && person.team.id !== ownTeam?.id && !person.team.locked).map((person) => <option key={person.team!.id} value={person.team!.id}>{person.team!.name}</option>)}</select></label>
                  <label>You offer<select value={tradeOffer} onChange={(event) => setTradeOffer(event.target.value)}><option value="">Choose player…</option>{ownTeam?.squad.map((player) => <option key={player.id} value={player.id}>{player.name} · {player.status}</option>)}</select></label>
                  <label>Request in return<select value={tradeRequest} onChange={(event) => setTradeRequest(event.target.value)}><option value="">Choose player…</option>{room.participants.find((person) => person.team?.id === tradeTarget)?.team?.squad.map((player) => <option key={player.id} value={player.id}>{player.name} · {player.status}</option>)}</select></label>
                  <button className="button outline" disabled={!tradeTarget || !tradeOffer || !tradeRequest || busy} onClick={() => actionRoom("/trades", "POST", { toTeamId: tradeTarget, offeredPlayerId: tradeOffer, requestedPlayerId: tradeRequest }, "Trade proposed. Both managers must accept before it is applied.")}>Propose trade</button>
                </div>}
                {room.trades.map((trade, index) => {
                  const from = room.participants.find((person) => person.team?.id === trade.fromTeamId);
                  const to = room.participants.find((person) => person.team?.id === trade.toTeamId);
                  const isParty = Boolean(identity && (from?.userId === identity.id || to?.userId === identity.id));
                  const hasAccepted = Boolean(identity && trade.acceptedBy.includes(identity.id));
                  const canAccept = Boolean(from?.team && to?.team && !from.team.locked && !to.team.locked);
                  const offeredName = room.players.find((player) => player.id === trade.offeredPlayerId)?.name ?? from?.team?.squad.find((player) => player.id === trade.offeredPlayerId)?.name ?? "Unavailable player";
                  const requestedName = room.players.find((player) => player.id === trade.requestedPlayerId)?.name ?? to?.team?.squad.find((player) => player.id === trade.requestedPlayerId)?.name ?? "Unavailable player";
                  const acceptedNames = trade.acceptedBy.map((userId) => room.participants.find((person) => person.userId === userId)?.username).filter(Boolean).join(", ");
                  return <div className="trade-row" key={`${trade.fromTeamId}-${index}`}><div><b>{from?.team?.name} ↔ {to?.team?.name}</b><small>{offeredName} ↔ {requestedName}</small>{trade.status === "pending" && trade.acceptedBy.length > 0 && <small>Accepted by {acceptedNames || "one manager"}; waiting for the other manager.</small>}{trade.resolutionNote && <small className="trade-resolution-note">{trade.resolutionNote}</small>}</div><span className={`trade-status ${trade.status}`}>{trade.status === "pending" ? `${trade.acceptedBy.length}/2 accepted` : trade.status}</span>{trade.status === "pending" && isParty && <div className="row-actions trade-actions">{!hasAccepted && <button className="button primary small" disabled={busy || !canAccept} title={!canAccept ? "Both teams must be unlocked to accept." : "Accept this trade"} onClick={() => actionRoom(`/trades/${index}/respond`, "POST", { action: "accept" }, "Your approval is recorded. The trade completes when both managers accept.")}><Check size={14} />Accept</button>}<button className="button outline small" disabled={busy} title="Reject this trade" onClick={() => actionRoom(`/trades/${index}/respond`, "POST", { action: "decline" }, "Trade rejected.")}><X size={14} />Reject</button></div>}</div>;
                })}
              </section>
            </div>
            <aside className="squad-side">
              <section className="panel"><div className="section-heading"><span className="heading-icon"><Users size={17} /></span><div><h2>Team squads</h2><p>{room.participants.filter((person) => (person.seatRole ?? "player") === "player" && person.team).length} teams · open a team to view its players</p></div></div>{room.participants.filter((person) => (person.seatRole ?? "player") === "player" && person.team).map((person) => <details className="team-squad" key={person.team!.id}><summary><div><b>{person.team!.name}</b><small>{person.team!.squad.length} players · {person.team!.xiLocked ? "XI locked" : "XI not locked"}</small></div>{person.team!.disqualifiedReason ? <span className="status-bad">Review</span> : person.team!.locked ? <span className="status-good">Locked</span> : <span className="status-wait">In progress</span>}</summary><div className="team-squad-list">{person.team!.squad.map((player) => <div key={player.id}><span>{player.name}</span><small>{player.role} · {player.status}</small></div>)}</div></details>)}</section>
              <section className="panel"><div className="section-heading"><span className="heading-icon"><ShieldCheck size={17} /></span><div><h2>Continue to export</h2><p>Run final team validation to open the export step.</p></div></div>{host ? <>{room.players.some((player) => player.state === "available") && room.participants.some((person) => (person.seatRole ?? "player") === "player" && person.team && !person.team.locked && person.team.squad.length < room.settings.maxSquadSize) && <button className="button outline wide" disabled={busy} onClick={() => actionRoom("/auction/resume")}>Resume auction for squad corrections <ArrowRight size={15} /></button>}<button className="button primary wide" disabled={busy} onClick={() => { if (window.confirm("Run final validation now? Teams without a valid locked XI or below the squad minimum will be disqualified.")) actionRoom("/finalize"); }}>Validate teams &amp; continue to export <ShieldCheck size={16} /></button></> : <p className="helper-text">Only the room host can run final validation. Ask the host to continue to export.</p>}<p className="helper-text">Teams below the minimum, unable to form a valid XI, or without a locked XI will be disqualified.</p></section>
            </aside>
          </div>
          </>}

          {room.phase === "complete" && <div className="export-layout">
            <div className="export-main"><section className="panel export-options"><div className="section-heading"><span className="heading-icon"><Sparkles size={17} /></span><div><h2>Set your tournament</h2><p>Choose match rules before exporting your lineup.</p></div></div>
              <div className="export-option-grid"><label>Tournament format<select value={room.exportOptions.format} onChange={(event) => actionRoom("/export-options", "PUT", { ...room.exportOptions, format: event.target.value })}><option value="round-robin">Round robin</option><option value="single-elimination">Single elimination</option><option value="double-elimination">Double elimination</option></select></label><label className="check-label impact-toggle"><input type="checkbox" checked={room.exportOptions.impactPlayer} onChange={(event) => actionRoom("/export-options", "PUT", { ...room.exportOptions, impactPlayer: event.target.checked })} /> Enable Impact Player rule</label></div>
              <div className="eligible-banner"><Trophy size={17} /><span><b>{eligibleCount} eligible teams</b><small>Count excludes disqualified teams.</small></span></div>
            </section>
              <section className="panel prompt-panel"><div className="section-heading"><span className="heading-icon coral-icon"><Sparkles size={17} /></span><div><h2>Prompt for an external AI</h2><p>This is a prompt template—not a tournament simulation.</p></div></div><div className="prompt-box">{tournamentPrompt || "Choose tournament options to generate your prompt."}</div><button className="button outline small" onClick={async () => { const result = await actionRoom("/export-options", "PUT", room.exportOptions); if (result?.prompt) await navigator.clipboard.writeText(result.prompt); setNotice("External AI prompt copied."); }}><Copy size={15} /> Copy prompt</button></section>
            </div>
            <aside className="export-side"><section className="panel eligible-panel"><div className="section-heading"><span className="heading-icon"><ShieldCheck size={17} /></span><div><h2>Final teams</h2><p>Disqualification reasons are shown clearly.</p></div></div>{room.participants.filter((person) => (person.seatRole ?? "player") === "player" && person.team).map((person) => <div className="validation-row" key={person.team!.id}><div><b>{person.team!.name}</b><small>{person.team!.squad.length} players · {person.team!.playingXi.length} XI</small>{person.team!.disqualifiedReason && <small className="disqualify-reason">{person.team!.disqualifiedReason}</small>}</div>{person.team!.disqualifiedReason ? <span className="status-bad">Disqualified</span> : <span className="status-good">Eligible</span>}</div>)}</section><section className="panel export-download"><h2>Take it with you</h2><p>Download room settings, teams, squads, playing XIs and your external AI prompt.</p><button className="button primary wide" onClick={() => downloadExport("md")}><Download size={16} /> Export Markdown</button><button className="button outline wide" onClick={() => downloadExport("pdf")}><Download size={16} /> Export PDF</button></section></aside>
          </div>}
        </section>}
      </main>
      <footer className="site-footer"><span>© BIDROOM 2026</span><span>AUCTION RULES ARE CONFIGURABLE · PLAY FAIR</span><a href="https://github.com/" target="_blank" rel="noreferrer">HOW IT WORKS <ArrowRight size={12} /></a></footer>
    </div>
  );
}

export default App;
