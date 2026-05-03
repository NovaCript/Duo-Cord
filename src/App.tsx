import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Hash, Plus, Users, Volume2, Mic, MicOff, Headphones, Settings, PhoneOff, Video, Monitor, Maximize, Minimize, PictureInPicture } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

// --- Types ---
interface Message {
  id: number;
  user: string;
  content: string;
  timestamp: string;
}

// --- App Component (Monolith) ---
export default function App() {
  // Global State
  const [username, setUsername] = useState<string>('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [onlineUsers, setOnlineUsers] = useState<string[]>([]);
  const [showMembers, setShowMembers] = useState(true);
  const [activeChannel, setActiveChannel] = useState('general');
  
  // WebSocket
  const wsRef = useRef<WebSocket | null>(null);

  // WebRTC & Voice State
  const [isInVoice, setIsInVoice] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isDeafened, setIsDeafened] = useState(false);
  const [isCameraOn, setIsCameraOn] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [isLocalMinimized, setIsLocalMinimized] = useState(false);
  const [voiceVolume, setVoiceVolume] = useState(1);
  const [mediaVolume, setMediaVolume] = useState(0.5);
  const [callMode, setCallMode] = useState<'integrated' | 'floating' | 'fullscreen'>('integrated');
  
  // Layout State
  const [leftPanelWidth, setLeftPanelWidth] = useState(240);
  const [rightPanelWidth, setRightPanelWidth] = useState(150);
  const [chatPanelWidth, setChatPanelWidth] = useState(350);

  // Media & WebRTC Refs
  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const screenTracksRef = useRef<MediaStreamTrack[]>([]);
  const pcsRef = useRef<Record<string, RTCPeerConnection>>({});
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [minimizedPeers, setMinimizedPeers] = useState<Set<string>>(new Set());

  // --- Initialization ---
  useEffect(() => {
    let name = localStorage.getItem('duocord_username');
    if (!name) {
      name = prompt("Enter your username:") || `User_${Math.floor(Math.random() * 1000)}`;
      localStorage.setItem('duocord_username', name);
    }
    setUsername(name);

    fetch('/api/messages')
      .then(res => res.json())
      .then(data => setMessages(data));

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'join', user: name }));
    };

    ws.onmessage = async (event) => {
      const data = JSON.parse(event.data);
      
      if (data.type === 'users') {
        setOnlineUsers(data.users);
      } else if (data.type === 'chat') {
        setMessages(prev => [...prev, data]);
      } else if (data.type === 'user-joined-voice') {
        // Someone joined the room we are in. Create a PC and offer.
        handleNewPeer(data.username, true);
      } else if (data.type === 'user-left-voice') {
        removePeer(data.username);
      } else if (data.type === 'signal') {
        handleSignal(data.sender, data.signal);
      }
    };

    return () => {
      ws.close();
    };
  }, []);

  // --- WebRTC Logic ---
  const sendSignal = (target: string, signal: any) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'signal', target, signal }));
    }
  };

  const createPeerConnection = (peerUsername: string) => {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        sendSignal(peerUsername, { type: 'candidate', candidate: e.candidate });
      }
    };

    pc.ontrack = (e) => {
      const addTrack = () => {
        setRemoteStreams(prev => {
          const stream = prev[peerUsername] || new MediaStream();
          // Check if track is already added to avoid duplicates
          if (!stream.getTracks().some(t => t.id === e.track.id)) {
            stream.addTrack(e.track);
            return { ...prev, [peerUsername]: new MediaStream(stream.getTracks()) };
          }
          return prev;
        });
      };

      const removeTrack = () => {
        setRemoteStreams(prev => {
          const stream = prev[peerUsername];
          if (stream) {
            stream.removeTrack(e.track);
            // If stream is empty, remove it entirely? Or keep empty stream?
            // Keeping empty stream is safer for now to avoid UI flicker if audio remains
            return { ...prev, [peerUsername]: new MediaStream(stream.getTracks()) };
          }
          return prev;
        });
      };

      addTrack();

      e.track.addEventListener('ended', removeTrack);
      e.track.addEventListener('mute', removeTrack);
      e.track.addEventListener('unmute', addTrack);
    };

    pc.onnegotiationneeded = async () => {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendSignal(peerUsername, { type: 'offer', offer });
      } catch (err) {
        console.error("Negotiation error:", err);
      }
    };

    // Add existing local tracks
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => {
        pc.addTrack(track, localStreamRef.current!);
      });
    }

    pcsRef.current[peerUsername] = pc;
    return pc;
  };

  const handleNewPeer = async (peerUsername: string, createOffer: boolean) => {
    if (pcsRef.current[peerUsername]) return;
    const pc = createPeerConnection(peerUsername);
    // If createOffer is true, negotiationneeded will fire automatically because we added tracks.
  };

  const handleSignal = async (sender: string, signal: any) => {
    let pc = pcsRef.current[sender];
    if (!pc && signal.type === 'offer') {
      pc = createPeerConnection(sender);
    }
    if (!pc) return;

    try {
      if (signal.type === 'offer') {
        await pc.setRemoteDescription(new RTCSessionDescription(signal.offer));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendSignal(sender, { type: 'answer', answer });
      } else if (signal.type === 'answer') {
        await pc.setRemoteDescription(new RTCSessionDescription(signal.answer));
      } else if (signal.type === 'candidate') {
        await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
      }
    } catch (err) {
      console.error(`Error handling signal from ${sender}:`, err);
    }
  };

  const removePeer = (peerUsername: string) => {
    if (pcsRef.current[peerUsername]) {
      pcsRef.current[peerUsername].close();
      delete pcsRef.current[peerUsername];
    }
    setRemoteStreams(prev => {
      const newStreams = { ...prev };
      delete newStreams[peerUsername];
      return newStreams;
    });
  };

  // --- Voice Controls ---
  const joinVoice = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          autoGainControl: true,
          echoCancellation: true,
          noiseSuppression: true
        } 
      });
      localStreamRef.current = stream;
      
      // Apply initial mute state
      stream.getAudioTracks().forEach(t => t.enabled = !isMuted);

      setIsInVoice(true);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'join-voice', room: 'Lounge' }));
      }
    } catch (err) {
      console.error("Failed to get audio:", err);
      alert("Microphone access is required to join voice.");
    }
  };

  const leaveVoice = () => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'leave-voice' }));
    }
    
    // Close all connections
    Object.keys(pcsRef.current).forEach(peer => removePeer(peer));
    
    // Stop local tracks
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(t => t.stop());
      localStreamRef.current = null;
    }
    if (localVideoRef.current) localVideoRef.current.srcObject = null;

    setIsInVoice(false);
    setIsCameraOn(false);
    setIsScreenSharing(false);
    setRemoteStreams({} as Record<string, MediaStream>);
    setMinimizedPeers(new Set());
    screenTracksRef.current = [];
  };

  // Mute/Deafen Effects
  useEffect(() => {
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach(t => t.enabled = !isMuted);
    }
  }, [isMuted]);

  // --- Media Toggles ---
  const toggleCamera = async () => {
    if (isCameraOn) {
      // Turn off
      const videoTrack = localStreamRef.current?.getVideoTracks().find(t => t.label.includes('camera') || !t.label.includes('screen'));
      if (videoTrack) {
        videoTrack.stop();
        localStreamRef.current?.removeTrack(videoTrack);
        Object.values(pcsRef.current).forEach((pc: RTCPeerConnection) => {
          const sender = pc.getSenders().find(s => s.track === videoTrack);
          if (sender) pc.removeTrack(sender);
        });
      }
      setIsCameraOn(false);
    } else {
      // Turn on
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        const videoTrack = stream.getVideoTracks()[0];
        localStreamRef.current?.addTrack(videoTrack);
        
        Object.values(pcsRef.current).forEach((pc: RTCPeerConnection) => {
          pc.addTrack(videoTrack, localStreamRef.current!);
        });
        
        if (localVideoRef.current) localVideoRef.current.srcObject = localStreamRef.current;
        setIsCameraOn(true);
      } catch (err) {
        console.error("Camera error:", err);
      }
    }
  };

  const toggleScreenShare = async () => {
    if (isScreenSharing) {
      // Turn off
      screenTracksRef.current.forEach(track => {
        track.stop();
        localStreamRef.current?.removeTrack(track);
        Object.values(pcsRef.current).forEach((pc: RTCPeerConnection) => {
          const sender = pc.getSenders().find(s => s.track === track);
          if (sender) {
            pc.removeTrack(sender);
          }
        });
      });
      screenTracksRef.current = [];
      setIsScreenSharing(false);
    } else {
      // Turn on
      try {
        const stream = await (navigator.mediaDevices as any).getDisplayMedia({ video: true, audio: true });
        const tracks = stream.getTracks();
        screenTracksRef.current = tracks;
        
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          videoTrack.onended = () => {
            screenTracksRef.current.forEach(t => {
              t.stop();
              localStreamRef.current?.removeTrack(t);
              Object.values(pcsRef.current).forEach((pc: RTCPeerConnection) => {
                const sender = pc.getSenders().find(s => s.track === t);
                if (sender) {
                  pc.removeTrack(sender);
                }
              });
            });
            screenTracksRef.current = [];
            setIsScreenSharing(false);
          };
        }

        tracks.forEach(track => {
          localStreamRef.current?.addTrack(track);
          Object.values(pcsRef.current).forEach((pc: RTCPeerConnection) => {
            pc.addTrack(track, localStreamRef.current!);
          });
        });

        setIsScreenSharing(true);
      } catch (err) {
        console.error("Screen share error:", err);
      }
    }
  };

  // --- Chat Logic ---
  const sendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || !username || !wsRef.current) return;
    wsRef.current.send(JSON.stringify({ type: 'chat', user: username, content: input }));
    setInput('');
  };

  const changeUsername = () => {
    const newName = prompt("Enter new username:", username);
    if (newName && newName.trim() !== "" && newName !== username) {
      localStorage.setItem('duocord_username', newName.trim());
      setUsername(newName.trim());
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'join', user: newName.trim() }));
      }
    }
  };

  // --- Render Helpers ---
  const renderCallInterface = () => {
    const toggleMinimize = (peerName: string) => {
      setMinimizedPeers(prev => {
        const next = new Set(prev);
        if (next.has(peerName)) next.delete(peerName);
        else next.add(peerName);
        return next;
      });
    };

    const innerContent = (
      <>
        <div className={`flex items-center justify-between bg-[#1e1f22] px-4 py-3 ${callMode === 'floating' ? 'cursor-move' : ''}`}>
          <div className="flex items-center gap-2 text-[#23a559]">
            <div className="h-2 w-2 animate-pulse rounded-full bg-[#23a559]" />
            <span className="text-sm font-bold uppercase tracking-wider">Lounge - Voice Connected</span>
          </div>
          <div className="flex items-center gap-4" onPointerDown={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2" title="Voice Volume">
              <Mic size={16} className="text-[#b5bac1]" />
              <input 
                type="range" min="0" max="1" step="0.01" value={voiceVolume}
                onChange={(e) => setVoiceVolume(parseFloat(e.target.value))}
                className="w-16 accent-[#5865f2]"
              />
            </div>
            <div className="flex items-center gap-2" title="Media Volume">
              <Monitor size={16} className="text-[#b5bac1]" />
              <input 
                type="range" min="0" max="1" step="0.01" value={mediaVolume}
                onChange={(e) => setMediaVolume(parseFloat(e.target.value))}
                className="w-16 accent-[#5865f2]"
              />
            </div>
            <div className="h-4 w-[1px] bg-[#3f4147]" />
            <button onClick={() => setCallMode(callMode === 'integrated' ? 'fullscreen' : 'integrated')} className="text-[#b5bac1] hover:text-white">
              {callMode === 'fullscreen' ? <Minimize size={18} /> : <Maximize size={18} />}
            </button>
            <button onClick={() => setCallMode(callMode === 'floating' ? 'integrated' : 'floating')} className="text-[#b5bac1] hover:text-white">
              <PictureInPicture size={18} />
            </button>
          </div>
        </div>

        <div className="relative flex-1 bg-black p-2 flex flex-wrap items-center justify-center gap-2 overflow-y-auto">
          {/* Remote Streams */}
          {Object.entries(remoteStreams).map(([peerName, stream]) => {
            const mediaStream = stream as MediaStream;
            const hasVideo = mediaStream.getVideoTracks().length > 0;
            const isMinimized = minimizedPeers.has(peerName);
            const showVideo = hasVideo && !isMinimized;

            if (!showVideo) {
              return (
                <div key={peerName} className="relative flex items-center gap-3 bg-[#1e1f22] p-3 rounded-lg border border-[#1e1f22] min-w-[200px] h-fit">
                  <div className="hidden">
                    <VideoPlayer stream={mediaStream} muted={isDeafened} voiceVolume={voiceVolume} mediaVolume={mediaVolume} />
                  </div>
                  <div className="relative h-10 w-10 rounded-full bg-[#5865f2] flex items-center justify-center font-bold text-white shrink-0">
                    {peerName.charAt(0).toUpperCase()}
                  </div>
                  <div className="flex-1 flex flex-col">
                    <span className="text-sm font-bold text-white">{peerName}</span>
                    <span className="text-xs text-[#b5bac1]">{hasVideo ? 'Video Minimized' : 'Voice Only'}</span>
                  </div>
                  {hasVideo && (
                    <button onClick={() => toggleMinimize(peerName)} className="text-[#b5bac1] hover:text-white p-1" title="Expand Video">
                      <Maximize size={16} />
                    </button>
                  )}
                </div>
              );
            }

            return (
              <div key={peerName} className="relative aspect-video flex-1 min-w-[300px] max-w-full rounded-lg overflow-hidden bg-[#1e1f22] border border-[#1e1f22] group">
                <VideoPlayer stream={mediaStream} muted={isDeafened} voiceVolume={voiceVolume} mediaVolume={mediaVolume} />
                <div className="absolute bottom-2 left-2 rounded bg-black/60 px-2 py-1 text-xs text-white backdrop-blur-sm z-10">{peerName}</div>
                <button 
                  onClick={() => toggleMinimize(peerName)} 
                  className="absolute top-2 right-2 rounded bg-black/60 p-1.5 text-white opacity-0 transition-opacity group-hover:opacity-100 hover:bg-black/80 z-10"
                  title="Minimize Video"
                >
                  <Minimize size={16} />
                </button>
              </div>
            );
          })}
          
          {/* Local Stream (if camera or screen is on) */}
          {(isCameraOn || isScreenSharing) && (
            isLocalMinimized ? (
              <div className="relative flex items-center gap-3 bg-[#1e1f22] p-3 rounded-lg border border-[#1e1f22] min-w-[200px] h-fit">
                <div className="hidden">
                  <VideoPlayer stream={localStreamRef.current} muted={true} voiceVolume={0} mediaVolume={0} />
                </div>
                <div className="relative h-10 w-10 rounded-full bg-[#5865f2] flex items-center justify-center font-bold text-white shrink-0">
                  You
                </div>
                <div className="flex-1 flex flex-col">
                  <span className="text-sm font-bold text-white">You</span>
                  <span className="text-xs text-[#b5bac1]">Video Minimized</span>
                </div>
                <button onClick={() => setIsLocalMinimized(false)} className="text-[#b5bac1] hover:text-white p-1" title="Expand Video">
                  <Maximize size={16} />
                </button>
              </div>
            ) : (
              <div className="relative aspect-video flex-1 min-w-[300px] max-w-full rounded-lg overflow-hidden bg-[#1e1f22] border border-[#1e1f22] group">
                <VideoPlayer stream={localStreamRef.current} muted={true} voiceVolume={0} mediaVolume={0} />
                <div className="absolute bottom-2 left-2 rounded bg-black/60 px-2 py-1 text-xs text-white backdrop-blur-sm z-10">You</div>
                <button 
                  onClick={() => setIsLocalMinimized(true)} 
                  className="absolute top-2 right-2 rounded bg-black/60 p-1.5 text-white opacity-0 transition-opacity group-hover:opacity-100 hover:bg-black/80 z-10"
                  title="Minimize Video"
                >
                  <Minimize size={16} />
                </button>
              </div>
            )
          )}

          {Object.keys(remoteStreams).length === 0 && !isCameraOn && !isScreenSharing && (
            <div className="text-[#b5bac1] flex flex-col items-center">
              <div className="h-16 w-16 rounded-full bg-[#313338] flex items-center justify-center mb-4">
                <Mic size={32} className="text-[#5865f2]" />
              </div>
              <p>You are the only one here.</p>
              <p className="text-sm mt-1">Waiting for others to join Lounge...</p>
            </div>
          )}
        </div>

        <div className="flex items-center justify-center gap-4 bg-[#232428] p-4" onPointerDown={(e) => e.stopPropagation()}>
          <button onClick={toggleCamera} className={`rounded-full p-4 transition-colors ${isCameraOn ? 'bg-[#3f4147] text-white' : 'bg-[#313338] text-[#b5bac1] hover:text-white'}`}>
            <Video size={24} />
          </button>
          <button onClick={toggleScreenShare} className={`rounded-full p-4 transition-colors ${isScreenSharing ? 'bg-[#5865f2] text-white' : 'bg-[#313338] text-[#b5bac1] hover:text-white'}`}>
            <Monitor size={24} />
          </button>
          <button onClick={leaveVoice} className="rounded-full bg-[#f23f42] p-4 text-white transition-colors hover:bg-[#da373c]">
            <PhoneOff size={24} />
          </button>
        </div>
      </>
    );

    if (callMode === 'floating') {
      return (
        <motion.div drag dragMomentum={false} className="absolute z-50 flex flex-col overflow-hidden rounded-xl border border-[#1e1f22] bg-[#2b2d31] shadow-2xl" style={{ width: '600px', height: '450px', resize: 'both', top: '80px', right: '80px', minWidth: '400px', minHeight: '300px' }}>
          {innerContent}
        </motion.div>
      );
    }

    if (callMode === 'fullscreen') {
      return <div className="fixed inset-0 z-50 flex flex-col bg-[#2b2d31]">{innerContent}</div>;
    }

    return <div className="flex-1 flex flex-col bg-[#2b2d31] border-r border-[#1e1f22]">{innerContent}</div>;
  };

  return (
    <div className="flex h-screen w-full select-none font-sans text-[#dbdee1]">
      <AnimatePresence>
        {isInVoice && callMode !== 'integrated' && renderCallInterface()}
      </AnimatePresence>

      {/* Server Sidebar */}
      <div className="flex w-[72px] flex-col items-center bg-[#1e1f22] py-3">
        <div className="group relative flex h-12 w-12 cursor-pointer items-center justify-center rounded-[24px] bg-[#313338] text-white transition-all hover:rounded-[16px] hover:bg-[#5865f2]">
          <Hash size={28} />
        </div>
        <div className="my-2 h-[2px] w-8 rounded-full bg-[#35363c]" />
      </div>

      {/* Channel Sidebar */}
      <div 
        className="flex flex-col bg-[#2b2d31] relative shrink-0"
        style={{ width: leftPanelWidth }}
      >
        <div className="flex h-12 items-center border-b border-[#1e1f22] px-4 font-bold shadow-sm hover:bg-[#35373c] cursor-pointer text-white truncate">
          DuoCord Server
        </div>
        
        <div className="flex-1 overflow-y-auto px-2 py-4">
          <div className="mb-4">
            <div className="flex items-center px-2 text-[12px] font-bold uppercase tracking-wider text-[#949ba4] mb-1">
              Text Channels
            </div>
            <div onClick={() => setActiveChannel('general')} className={`group flex cursor-pointer items-center rounded px-2 py-1.5 transition-colors ${activeChannel === 'general' ? 'bg-[#3f4147] text-white' : 'text-[#949ba4] hover:bg-[#35373c] hover:text-[#dbdee1]'}`}>
              <Hash size={20} className="mr-1.5 opacity-60 shrink-0" />
              <span className="font-medium truncate">general</span>
            </div>
          </div>

          <div className="mb-4">
            <div className="flex items-center px-2 text-[12px] font-bold uppercase tracking-wider text-[#949ba4] mb-1">
              Voice Channels
            </div>
            <div onClick={() => !isInVoice && joinVoice()} className={`group flex cursor-pointer items-center rounded px-2 py-1.5 transition-colors ${isInVoice ? 'bg-[#3f4147] text-white' : 'text-[#949ba4] hover:bg-[#35373c] hover:text-[#dbdee1]'}`}>
              <Volume2 size={20} className="mr-1.5 opacity-60 shrink-0" />
              <span className="font-medium truncate">Lounge</span>
            </div>
          </div>
        </div>

        {/* User Bar */}
        <div className="flex h-[52px] items-center bg-[#232428] px-2 overflow-hidden">
          <div onClick={changeUsername} className="flex flex-1 cursor-pointer items-center rounded p-1 hover:bg-[#3f4147] min-w-0" title="Click to change nickname">
            <div className="relative h-8 w-8 rounded-full bg-[#5865f2] flex items-center justify-center font-bold text-white shrink-0">
              {username?.charAt(0).toUpperCase()}
              <div className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-[3px] border-[#232428] bg-[#23a559]" />
            </div>
            <div className="ml-2 overflow-hidden">
              <div className="truncate text-sm font-bold leading-tight text-white">{username}</div>
              <div className="text-[12px] leading-tight text-[#b5bac1]">Online</div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button onClick={() => setIsMuted(!isMuted)} className={`flex h-8 w-8 items-center justify-center rounded transition-colors hover:bg-[#3f4147] ${isMuted ? 'text-[#f23f42]' : 'text-[#dbdee1]'}`}>
              {isMuted ? <MicOff size={20} /> : <Mic size={20} />}
            </button>
            <button onClick={() => setIsDeafened(!isDeafened)} className={`flex h-8 w-8 items-center justify-center rounded transition-colors hover:bg-[#3f4147] ${isDeafened ? 'text-[#f23f42]' : 'text-[#dbdee1]'}`}>
              <Headphones size={20} />
            </button>
            {isInVoice ? (
              <button onClick={leaveVoice} className="flex h-8 w-8 items-center justify-center rounded text-[#f23f42] transition-colors hover:bg-[#3f4147]" title="Disconnect">
                <PhoneOff size={20} />
              </button>
            ) : (
              <button className="flex h-8 w-8 items-center justify-center rounded text-[#dbdee1] transition-colors hover:bg-[#3f4147]">
                <Settings size={20} />
              </button>
            )}
          </div>
        </div>

        {/* Resizer Handle */}
        <div 
          className="absolute top-0 right-0 w-1 h-full cursor-col-resize hover:bg-[#5865f2] z-10"
          onMouseDown={(e) => {
            e.preventDefault();
            const startX = e.clientX;
            const startWidth = leftPanelWidth;
            const handleMouseMove = (moveEvent: MouseEvent) => {
              setLeftPanelWidth(Math.max(150, Math.min(400, startWidth + (moveEvent.clientX - startX))));
            };
            const handleMouseUp = () => {
              window.removeEventListener('mousemove', handleMouseMove);
              window.removeEventListener('mouseup', handleMouseUp);
            };
            window.addEventListener('mousemove', handleMouseMove);
            window.addEventListener('mouseup', handleMouseUp);
          }}
        />
      </div>

      {/* Main Content Area */}
      <div className="flex flex-1 flex-col bg-[#313338]">
        <div className="flex h-12 items-center border-b border-[#1e1f22] px-4 shadow-sm">
          <Hash size={24} className="mr-2 text-[#80848e]" />
          <span className="font-bold text-white">{activeChannel}</span>
          <div className="ml-auto flex items-center gap-4">
            <Users size={24} className={`cursor-pointer transition-colors ${showMembers ? 'text-white' : 'text-[#b5bac1] hover:text-[#dbdee1]'}`} onClick={() => setShowMembers(!showMembers)} />
          </div>
        </div>

        <div className="flex flex-1 overflow-hidden">
          {isInVoice && callMode === 'integrated' && renderCallInterface()}

          <div 
            className={`flex flex-col relative ${isInVoice && callMode === 'integrated' ? 'shrink-0' : 'flex-1'}`}
            style={isInVoice && callMode === 'integrated' ? { width: chatPanelWidth } : {}}
          >
            {/* Chat Resizer Handle (Left side of chat panel) */}
            {isInVoice && callMode === 'integrated' && (
              <div 
                className="absolute top-0 left-0 w-1 h-full cursor-col-resize hover:bg-[#5865f2] z-10"
                onMouseDown={(e) => {
                  e.preventDefault();
                  const startX = e.clientX;
                  const startWidth = chatPanelWidth;
                  const handleMouseMove = (moveEvent: MouseEvent) => {
                    // Dragging left increases width, dragging right decreases
                    const newWidth = startWidth + (startX - moveEvent.clientX);
                    setChatPanelWidth(Math.max(250, Math.min(600, newWidth)));
                  };
                  const handleMouseUp = () => {
                    window.removeEventListener('mousemove', handleMouseMove);
                    window.removeEventListener('mouseup', handleMouseUp);
                  };
                  window.addEventListener('mousemove', handleMouseMove);
                  window.addEventListener('mouseup', handleMouseUp);
                }}
              />
            )}

            <div className="flex-1 overflow-y-auto p-4">
              <div className="mb-8 flex flex-col">
                <div className="mb-2 flex h-16 w-16 items-center justify-center rounded-full bg-[#41434a] text-white">
                  <Hash size={40} />
                </div>
                <h1 className="text-3xl font-bold text-white">Welcome to #{activeChannel}!</h1>
                <p className="text-[#b5bac1]">This is the start of the #{activeChannel} channel.</p>
              </div>

              <div className="flex flex-col gap-4">
                {messages.map((msg, idx) => {
                  const prevMsg = messages[idx - 1];
                  const isConsecutive = prevMsg && prevMsg.user === msg.user && (new Date(msg.timestamp).getTime() - new Date(prevMsg.timestamp).getTime() < 300000);

                  return (
                    <div key={msg.id} className={`group flex gap-4 px-4 py-1 hover:bg-[#2e3035] ${isConsecutive ? '-mt-4' : ''}`}>
                      {!isConsecutive && (
                        <div className="mt-1 h-10 w-10 shrink-0 rounded-full bg-[#5865f2] flex items-center justify-center font-bold text-white">
                          {msg.user.charAt(0).toUpperCase()}
                        </div>
                      )}
                      {isConsecutive && <div className="w-10 shrink-0" />}
                      <div className="flex flex-col">
                        {!isConsecutive && (
                          <div className="flex items-baseline gap-2">
                            <span className="font-bold text-white hover:underline cursor-pointer">{msg.user}</span>
                            <span className="text-[12px] text-[#949ba4]">
                              {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                        )}
                        <div className="text-[#dbdee1]">{msg.content}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="px-4 pb-6">
              <form onSubmit={sendMessage} className="flex items-center rounded-lg bg-[#383a40] px-4 py-2.5">
                <div className="mr-4 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-[#b5bac1] text-[#313338] hover:bg-white">
                  <Plus size={16} />
                </div>
                <input type="text" value={input} onChange={(e) => setInput(e.target.value)} placeholder={`Message #${activeChannel}`} className="flex-1 bg-transparent text-[#dbdee1] outline-none placeholder:text-[#949ba4]" />
              </form>
            </div>
          </div>

          {showMembers && (
            <div 
              className="bg-[#2b2d31] border-l border-[#1e1f22] flex flex-col relative shrink-0"
              style={{ width: rightPanelWidth }}
            >
              {/* Resizer Handle */}
              <div 
                className="absolute top-0 left-0 w-1 h-full cursor-col-resize hover:bg-[#5865f2] z-10"
                onMouseDown={(e) => {
                  e.preventDefault();
                  const startX = e.clientX;
                  const startWidth = rightPanelWidth;
                  const handleMouseMove = (moveEvent: MouseEvent) => {
                    const newWidth = startWidth + (startX - moveEvent.clientX);
                    // Max width 10% of window or 300px, min 100px
                    const maxWidth = Math.min(300, window.innerWidth * 0.15); 
                    setRightPanelWidth(Math.max(100, Math.min(maxWidth, newWidth)));
                  };
                  const handleMouseUp = () => {
                    window.removeEventListener('mousemove', handleMouseMove);
                    window.removeEventListener('mouseup', handleMouseUp);
                  };
                  window.addEventListener('mousemove', handleMouseMove);
                  window.addEventListener('mouseup', handleMouseUp);
                }}
              />

              <div className="p-4">
                <h3 className="text-[10px] font-bold uppercase tracking-wider text-[#949ba4] mb-2 truncate">
                  Online — {onlineUsers.length}
                </h3>
                <div className="flex flex-col gap-1">
                  {onlineUsers.map(u => (
                    <div key={u} className="flex items-center gap-2 px-2 py-1.5 hover:bg-[#35373c] rounded cursor-pointer group">
                      <div className="relative h-6 w-6 rounded-full bg-[#5865f2] flex items-center justify-center font-bold text-white text-[10px] shrink-0">
                        {u.charAt(0).toUpperCase()}
                        <div className="absolute bottom-0 right-0 h-2 w-2 rounded-full border-[2px] border-[#2b2d31] bg-[#23a559] group-hover:border-[#35373c]" />
                      </div>
                      <span className="text-[#dbdee1] font-medium truncate text-[11px]">{u}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// Helper component to bind MediaStream to video element
function VideoPlayer({ stream, muted, voiceVolume, mediaVolume }: { stream: MediaStream | null, muted: boolean, voiceVolume: number, mediaVolume: number }) {
  const [audioTracks, setAudioTracks] = useState<MediaStreamTrack[]>([]);
  const [videoTracks, setVideoTracks] = useState<MediaStreamTrack[]>([]);

  useEffect(() => {
    if (stream) {
      const updateTracks = () => {
        setAudioTracks(stream.getAudioTracks().filter(t => t.readyState !== 'ended'));
        setVideoTracks(stream.getVideoTracks().filter(t => t.readyState !== 'ended'));
      };
      
      const handleAddTrack = (e: MediaStreamTrackEvent) => {
        e.track.addEventListener('ended', updateTracks);
        updateTracks();
      };
      
      const handleRemoveTrack = (e: MediaStreamTrackEvent) => {
        e.track.removeEventListener('ended', updateTracks);
        updateTracks();
      };

      updateTracks();
      stream.addEventListener('addtrack', handleAddTrack);
      stream.addEventListener('removetrack', handleRemoveTrack);
      
      const tracks = stream.getTracks();
      tracks.forEach(t => t.addEventListener('ended', updateTracks));
      
      return () => {
        stream.removeEventListener('addtrack', handleAddTrack);
        stream.removeEventListener('removetrack', handleRemoveTrack);
        tracks.forEach(t => t.removeEventListener('ended', updateTracks));
      };
    } else {
      setAudioTracks([]);
      setVideoTracks([]);
    }
  }, [stream]);

  return (
    <>
      <div className="absolute inset-0 flex flex-row items-center justify-center gap-1">
        {videoTracks.length > 0 ? (
          videoTracks.map(track => (
            <VideoTrackPlayer key={track.id} track={track} />
          ))
        ) : (
          <div className="h-full w-full bg-[#1e1f22]" />
        )}
      </div>
      {audioTracks.map((track, index) => (
        <AudioTrackPlayer key={track.id} track={track} muted={muted} volume={index === 0 ? voiceVolume : mediaVolume} />
      ))}
    </>
  );
}

function VideoTrackPlayer({ track }: { track: MediaStreamTrack; key?: string | number }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = new MediaStream([track]);
      ref.current.muted = true;
    }
  }, [track]);
  return <video ref={ref} autoPlay playsInline className="h-full w-full object-contain flex-1 min-w-0" />;
}

function AudioTrackPlayer({ track, muted, volume }: { track: MediaStreamTrack; muted: boolean; volume: number; key?: string | number }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = new MediaStream([track]);
      ref.current.muted = muted;
      ref.current.volume = volume;
    }
  }, [track, muted, volume]);
  return <audio ref={ref} autoPlay playsInline className="hidden" />;
}
