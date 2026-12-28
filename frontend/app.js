"use strict";

const TOKEN_STORAGE_KEY = "velora_device_token_v2";
const DEVICE_NAME_KEY = "velora_device_name_v2";

const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const DEVICE_PLATFORM = /Android/i.test(navigator.userAgent) ? "android" : IS_MOBILE ? "mobile" : "pc";

const state = {
    token: localStorage.getItem(TOKEN_STORAGE_KEY) || "",
    activeView: "core",
    conversationId: null,
    history: [],
    conversations: [],
    documentSessionId: null,
    isSending: false,
    isListening: false,
    wakeWordEnabled: localStorage.getItem("velora_wake_word_v2") === "true",
    deepResearchMode: false,
    speakReplies: localStorage.getItem("velora_speak_replies_v2") !== "false",
    isSpeaking: false,
    currentUser: null,
    ws: null,
    deferredInstallPrompt: null,
    audioLevel: 0,
    micAudioCtx: null,
    micStream: null,
};

const el = {
    sidebar: document.getElementById("sidebar"),
    sidebarScrim: document.getElementById("sidebar-scrim"),
    openSidebarBtn: document.getElementById("open-sidebar-btn"),
    closeSidebarBtn: document.getElementById("close-sidebar-btn"),
    activeViewTitle: document.getElementById("active-view-title"),
    welcome: document.getElementById("welcome"),
    orb: document.querySelector(".orb"),
    orbCanvas: document.getElementById("orb-canvas"),
    messages: document.getElementById("messages"),
    form: document.getElementById("chat-form"),
    input: document.getElementById("message-input"),
    sendButton: document.getElementById("send-button"),
    newChatButton: document.getElementById("new-chat"),
    recentChatList: document.getElementById("recent-chat-list"),
    recentChatEmpty: document.getElementById("recent-chat-empty"),
    connectionStatus: document.getElementById("connection-status"),
    connectionIndicator: document.getElementById("connection-indicator"),
    connectionSub: document.getElementById("connection-sub"),
    topStatus: document.getElementById("top-status"),
    topStatusDot: document.getElementById("top-status-dot"),
    micButton: document.getElementById("mic-button"),
    micLabel: document.getElementById("mic-label"),
    speechToggle: document.getElementById("speech-toggle"),
    speechToggleLabel: document.getElementById("speech-toggle-label"),
    voiceStatus: document.getElementById("voice-status"),
    documentButton: document.getElementById("document-button"),
    documentInput: document.getElementById("document-input"),
    wakeWordPill: document.getElementById("wake-word-pill"),
    researchModePill: document.getElementById("research-mode-pill"),
    deviceModeLabel: document.getElementById("device-mode-label"),
    installAppBtn: document.getElementById("install-app-btn"),
    quickBriefingBtn: document.getElementById("quick-briefing-btn"),
    navLinkBadge: document.getElementById("nav-link-badge"),
    profilePill: document.getElementById("profile-pill"),
    profileAvatar: document.getElementById("profile-avatar"),
    profileName: document.getElementById("profile-name"),
    profileRole: document.getElementById("profile-role"),
    authModal: document.getElementById("auth-modal"),
};

if (el.deviceModeLabel) {
    el.deviceModeLabel.textContent = DEVICE_PLATFORM === "android" ? "ANDROID NODE" : "PC NODE";
}

// ==========================================================
// API Fetch Helper with Auth Bearer Support
// ==========================================================

async function apiFetch(url, options = {}) {
    const headers = new Headers(options.headers || {});
    if (state.token) {
        headers.set("Authorization", `Bearer ${state.token}`);
    }
    const response = await fetch(url, { ...options, headers, credentials: "same-origin" });

    let data = null;
    const ctype = response.headers.get("content-type") || "";
    if (ctype.includes("application/json")) {
        data = await response.json();
    }

    if (response.status === 401) {
        openAuthModal();
        throw new Error(data?.detail || "Authentication required.");
    }
    if (!response.ok) {
        throw new Error(data?.detail || `HTTP ${response.status}`);
    }
    return data;
}

// ==========================================================
// Futuristic Neural Orb Canvas Renderer
// ==========================================================

function startOrbAnimation() {
    const canvas = el.orbCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    let phase = 0;

    function draw() {
        const w = canvas.width;
        const h = canvas.height;
        const cx = w / 2;
        const cy = h / 2;
        ctx.clearRect(0, 0, w, h);

        const baseRadius = Math.min(w, h) * 0.32;
        const energy = state.isListening
            ? Math.max(0.25, state.audioLevel * 1.8)
            : state.isSending
                ? 0.55
                : 0.14;

        ctx.beginPath();
        const points = 72;
        for (let i = 0; i <= points; i += 1) {
            const angle = (i / points) * Math.PI * 2;
            const wave =
                Math.sin(angle * 6 + phase * 2.4) * (6 * energy) +
                Math.cos(angle * 3 - phase * 1.7) * (5 * energy);
            const r = baseRadius + wave;
            const x = cx + Math.cos(angle) * r;
            const y = cy + Math.sin(angle) * r;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.strokeStyle = state.isListening
            ? "rgba(16, 185, 129, 0.78)"
            : state.isSending
                ? "rgba(139, 92, 246, 0.85)"
                : "rgba(0, 240, 255, 0.45)";
        ctx.lineWidth = 2;
        ctx.stroke();

        phase += state.isSending ? 0.065 : 0.025;
        requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
}

async function startMicVisualizer() {
    if (state.micAudioCtx || !navigator.mediaDevices?.getUserMedia) return;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const ctx = new AudioCtx();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        state.micAudioCtx = ctx;
        state.micStream = stream;

        const tick = () => {
            if (!state.micAudioCtx) return;
            analyser.getByteFrequencyData(data);
            const avg = data.reduce((a, b) => a + b, 0) / (data.length * 255);
            state.audioLevel = avg;
            requestAnimationFrame(tick);
        };
        tick();
    } catch {
        // Ignore visualizer denial; speech recognition still runs independently.
    }
}

function stopMicVisualizer() {
    state.audioLevel = 0;
    if (state.micStream) {
        state.micStream.getTracks().forEach((t) => t.stop());
        state.micStream = null;
    }
    if (state.micAudioCtx) {
        state.micAudioCtx.close().catch(() => {});
        state.micAudioCtx = null;
    }
}

function playFuturisticChime() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(520, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(1040, ctx.currentTime + 0.16);
        gain.gain.setValueAtTime(0.14, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.36);
    } catch {
        // Ignore audio context restriction before user gesture.
    }
}

// ==========================================================
// View Switching & Responsive Sidebar
// ==========================================================

const VIEW_TITLES = {
    core: "Neural Core",
    dashboard: "Unified Dashboard",
    files: "File Intelligence",
    link: "PC ↔ Mobile Link",
    security: "Memory & Security",
};

function closeMobileSidebar() {
    el.sidebar?.classList.remove("open");
    if (el.sidebarScrim) el.sidebarScrim.hidden = true;
}

function openMobileSidebar() {
    el.sidebar?.classList.add("open");
    if (el.sidebarScrim) el.sidebarScrim.hidden = false;
}

function switchView(viewName) {
    state.activeView = viewName;
    document.querySelectorAll(".view-panel").forEach((panel) => {
        panel.hidden = panel.id !== `view-${viewName}`;
    });
    document.querySelectorAll(".nav-item, .mob-nav-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.view === viewName);
    });
    if (el.activeViewTitle) {
        el.activeViewTitle.textContent = VIEW_TITLES[viewName] || "VELORA";
    }
    closeMobileSidebar();

    if (viewName === "dashboard") {
        loadDashboard();
        loadBriefing();
    } else if (viewName === "files") {
        loadLocalFiles("");
        loadDocSessions();
    } else if (viewName === "link") {
        loadDevices();
        if (!document.getElementById("pair-qr-img")?.src) {
            generatePairingCode();
        }
    } else if (viewName === "security") {
        loadMemories();
        loadDevices();
        loadSecurityAudit();
    }
}

document.querySelectorAll(".nav-item, .mob-nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
});
el.openSidebarBtn?.addEventListener("click", openMobileSidebar);
el.closeSidebarBtn?.addEventListener("click", closeMobileSidebar);
el.sidebarScrim?.addEventListener("click", closeMobileSidebar);

// ==========================================================
// Health & Connection Status
// ==========================================================

async function checkHealth() {
    try {
        const res = await fetch("/api/health", { cache: "no-store" });
        const data = await res.json();
        const aiOnline = data.status === "online" && data.ollama_available === true;

        if (el.connectionIndicator) {
            el.connectionIndicator.className = `status-dot ${aiOnline ? "online" : "offline"}`;
        }
        if (el.topStatusDot) {
            el.topStatusDot.className = `status-dot ${aiOnline ? "online" : "offline"}`;
        }
        if (el.connectionStatus) {
            el.connectionStatus.textContent = aiOnline ? "Neural Core Online" : "Automation Mode (AI Off)";
        }
        if (el.connectionSub) {
            el.connectionSub.textContent = `LAN ${data.lan_ip}:${data.http_port}`;
        }
        if (el.topStatus) {
            el.topStatus.textContent = aiOnline
                ? `${data.python_ai_model || "Ollama"} • Ready`
                : "Ollama offline • Tools ready";
        }
    } catch {
        if (el.connectionIndicator) el.connectionIndicator.className = "status-dot offline";
        if (el.topStatusDot) el.topStatusDot.className = "status-dot offline";
        if (el.connectionStatus) el.connectionStatus.textContent = "Server disconnected";
        if (el.topStatus) el.topStatus.textContent = "Offline";
    }
}

// ==========================================================
// Chat, Sources, Artifacts & Android Intents
// ==========================================================

function updateOrbState() {
    if (!el.orb) return;
    el.orb.classList.remove("listening", "thinking", "speaking");
    if (state.isListening) el.orb.classList.add("listening");
    else if (state.isSending) el.orb.classList.add("thinking");
    else if ("speechSynthesis" in window && window.speechSynthesis.speaking) el.orb.classList.add("speaking");
}

function showConversation() {
    const workspace = document.querySelector("#view-core .workspace");
    if (el.orb && workspace) {
        workspace.appendChild(el.orb);
        el.orb.classList.add("orb-chat-background");
    }
    if (el.welcome) el.welcome.hidden = true;
    if (el.messages) el.messages.hidden = false;
}

function showWelcome() {
    if (el.orb && el.welcome) {
        el.orb.classList.remove("orb-chat-background");
        const eyebrow = el.welcome.querySelector(".welcome-eyebrow");
        if (eyebrow) el.welcome.insertBefore(el.orb, eyebrow);
        else el.welcome.prepend(el.orb);
    }
    if (el.welcome) el.welcome.hidden = false;
    if (el.messages) {
        el.messages.replaceChildren();
        el.messages.hidden = true;
    }
}

function safeHttpUrl(value) {
    try {
        const u = new URL(value);
        return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
    } catch {
        return null;
    }
}

function parseSearchReply(reply) {
    const match = /\b(?:Web search results for:|Sources?\s*:)\s*/i.exec(reply);
    if (!match) return { answer: reply, sources: [] };
    const answer = reply.slice(0, match.index).trim();
    const lines = reply.slice(match.index + match[0].length).split(/\r?\n/);
    const sources = [];
    for (const raw of lines) {
        const line = raw.trim();
        const urlMatch = line.match(/https?:\/\/\S+/i);
        if (urlMatch) {
            const url = safeHttpUrl(urlMatch[0].replace(/[),.;]+$/, ""));
            if (url) {
                const title = line
                    .replace(urlMatch[0], "")
                    .replace(/^\s*(?:\[\d+\]|\d+[.)])\s*/, "")
                    .trim();
                sources.push({ title: title || new URL(url).hostname, url });
            }
        }
    }
    return sources.length ? { answer: answer || "Research results:", sources } : { answer: reply, sources: [] };
}

function executeAndroidIntent(intent, autoLaunch = true) {
    if (!intent) return null;
    let href = null;
    let label = "Open Action";

    if (intent.action === "call" && intent.target) {
        href = `tel:${intent.target.replace(/\s+/g, "")}`;
        label = `📞 Call ${intent.target}`;
    } else if (intent.action === "sms" && intent.target) {
        href = `sms:${intent.target.replace(/\s+/g, "")}?body=${encodeURIComponent(intent.text || "")}`;
        label = `💬 Send SMS to ${intent.target}`;
    } else if (intent.action === "whatsapp" && intent.target) {
        href = `https://wa.me/${intent.target}?text=${encodeURIComponent(intent.text || "")}`;
        label = `💬 Open WhatsApp (${intent.target})`;
    } else if (intent.action === "maps" && intent.target) {
        href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(intent.target)}`;
        label = `🗺 Navigate to ${intent.target}`;
    }

    if (href && autoLaunch && DEVICE_PLATFORM === "android") {
        window.location.href = href;
    }
    return href ? { href, label } : null;
}

function createMessage(role, text, options = {}) {
    const wrapper = document.createElement("article");
    wrapper.className = `message ${role}`;

    const avatar = document.createElement("div");
    avatar.className = "message-avatar";
    avatar.textContent = role === "user" ? "U" : "V";

    const content = document.createElement("div");
    content.className = "message-content";

    const name = document.createElement("div");
    name.className = "message-name";
    name.textContent = role === "user" ? (state.currentUser?.display_name || "You") : "VELORA";

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";

    if (options.typing) {
        bubble.innerHTML = `Thinking <span class="typing-dots"><span></span><span></span><span></span></span>`;
    } else if (role === "assistant") {
        renderAssistantBubble(bubble, text, options);
    } else {
        bubble.textContent = text;
    }

    content.append(name, bubble);
    wrapper.append(avatar, content);
    el.messages?.appendChild(wrapper);
    requestAnimationFrame(() => {
        if (el.messages) el.messages.scrollTop = el.messages.scrollHeight;
    });
    return wrapper;
}

function renderAssistantBubble(bubble, text, options = {}) {
    bubble.replaceChildren();
    const parsed = parseSearchReply(text);
    const body = document.createElement("div");
    body.textContent = parsed.answer;
    bubble.appendChild(body);

    const sourcesList = options.sources?.length ? options.sources : parsed.sources;
    if (sourcesList.length > 0) {
        const sec = document.createElement("section");
        sec.className = "search-sources";
        sec.innerHTML = `<div class="search-sources-heading">WEB RESEARCH SOURCES</div><div class="search-source-list"></div>`;
        const list = sec.querySelector(".search-source-list");
        sourcesList.forEach((src, i) => {
            const url = safeHttpUrl(src.url);
            if (!url) return;
            const card = document.createElement("article");
            card.className = "search-source-card";
            card.innerHTML = `
                <span class="search-source-number">${String(i + 1).padStart(2, "0")}</span>
                <div class="search-source-details">
                    <a class="search-source-title" target="_blank" rel="noopener noreferrer"></a>
                    <div class="search-source-domain"></div>
                </div>`;
            const link = card.querySelector("a");
            link.href = url;
            link.textContent = src.title || url;
            card.querySelector(".search-source-domain").textContent = new URL(url).hostname;
            list.appendChild(card);
        });
        bubble.appendChild(sec);
    }

    if (options.artifact?.type === "image" && options.artifact.url) {
        const preview = document.createElement("div");
        preview.className = "artifact-preview";
        const img = document.createElement("img");
        img.src = options.artifact.url;
        img.alt = options.artifact.filename || "PC Screenshot";
        preview.appendChild(img);
        bubble.appendChild(preview);
    }

    if (options.actionResult?.status === "confirmation_required") {
        const row = document.createElement("div");
        row.className = "inline-action-row";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "hud-chip-btn accent";
        btn.textContent = `Confirm: ${options.actionResult.action.replace("_", " ")}`;
        btn.addEventListener("click", () => {
            sendMessage(options.originalMessage || options.actionResult.action, { confirmAction: true });
            btn.disabled = true;
        });
        row.appendChild(btn);
        bubble.appendChild(row);
    }

    if (options.androidIntent) {
        const actionInfo = executeAndroidIntent(options.androidIntent, true);
        if (actionInfo) {
            const row = document.createElement("div");
            row.className = "inline-action-row";
            const a = document.createElement("a");
            a.href = actionInfo.href;
            a.className = "hud-chip-btn accent";
            a.style.textDecoration = "none";
            a.textContent = actionInfo.label;
            row.appendChild(a);
            bubble.appendChild(row);
        }
    }

    if (options.newMemories?.length) {
        options.newMemories.forEach((m) => {
            const chip = document.createElement("div");
            chip.className = "memory-chip";
            chip.textContent = `+ Memory saved: ${m.content}`;
            bubble.appendChild(chip);
        });
    }
}

function setSendingState(sending) {
    state.isSending = sending;
    updateOrbState();
    if (el.sendButton) el.sendButton.disabled = sending;
    if (el.input) el.input.disabled = sending;
}

async function sendMessage(rawMessage, opts = {}) {
    let message = rawMessage.trim();
    if (!message || state.isSending) return;

    if (state.deepResearchMode && !/^(research|search|investigate)\b/i.test(message)) {
        message = `research ${message}`;
    }

    switchView("core");
    showConversation();
    createMessage("user", message);

    if (el.input) {
        el.input.value = "";
        el.input.style.height = "auto";
    }

    state.history.push({ role: "user", content: message });
    setSendingState(true);
    const msgEl = createMessage("assistant", "", { typing: true });
    const bubble = msgEl.querySelector(".message-bubble");

    try {
        const headers = new Headers({ "Content-Type": "application/json" });
        if (state.token) headers.set("Authorization", `Bearer ${state.token}`);

        const response = await fetch("/api/chat/stream", {
            method: "POST",
            headers,
            credentials: "same-origin",
            body: JSON.stringify({
                message,
                conversation_id: state.conversationId,
                history: state.history.slice(-10),
                device_platform: DEVICE_PLATFORM,
                confirm_action: Boolean(opts.confirmAction),
            }),
        });

        if (response.status === 401) {
            openAuthModal();
            throw new Error("Authentication required.");
        }
        if (!response.ok || !response.body) {
            throw new Error(`HTTP ${response.status}`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let sseBuffer = "";
        let streamedText = "";
        let finalPayload = null;

        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            sseBuffer += decoder.decode(value, { stream: true });
            const events = sseBuffer.split("\n\n");
            sseBuffer = events.pop() || "";

            for (const ev of events) {
                const line = ev.split("\n").find((l) => l.startsWith("data:"));
                if (!line) continue;
                try {
                    const payload = JSON.parse(line.slice(5).trim());
                    if (payload.token) {
                        streamedText += payload.token;
                        if (bubble) bubble.textContent = streamedText;
                        if (el.messages) el.messages.scrollTop = el.messages.scrollHeight;
                    }
                    if (payload.done) {
                        finalPayload = payload;
                    }
                } catch {}
            }
        }

        const reply = (finalPayload?.reply || streamedText || "Done.").trim();
        if (finalPayload?.conversation_id) state.conversationId = finalPayload.conversation_id;

        if (bubble) {
            renderAssistantBubble(bubble, reply, {
                sources: finalPayload?.sources,
                artifact: finalPayload?.action_result?.artifact,
                actionResult: finalPayload?.action_result,
                androidIntent: finalPayload?.android_intent,
                newMemories: finalPayload?.new_memories,
                originalMessage: message,
            });
        }

        state.history.push({ role: "assistant", content: reply });
        speakText(reply);
        loadConversations();
    } catch (err) {
        if (bubble) bubble.textContent = `Command error: ${err.message}`;
    } finally {
        setSendingState(false);
    }
}

// ==========================================================
// Persistent Conversations
// ==========================================================

async function loadConversations() {
    try {
        const data = await apiFetch("/api/conversations");
        state.conversations = data.conversations || [];
        renderRecentChats();
    } catch {
        // Ignore if unauthenticated yet
    }
}

function renderRecentChats() {
    if (!el.recentChatList) return;
    el.recentChatList.replaceChildren();
    state.conversations.forEach((chat) => {
        const row = document.createElement("div");
        row.className = "recent-chat-row";

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "recent-chat-item" + (chat.id === state.conversationId ? " active" : "");
        btn.textContent = chat.title || "Conversation";
        btn.addEventListener("click", () => openSavedConversation(chat.id));

        const del = document.createElement("button");
        del.type = "button";
        del.className = "recent-chat-del";
        del.textContent = "✕";
        del.title = "Delete conversation";
        del.addEventListener("click", async (e) => {
            e.stopPropagation();
            await apiFetch(`/api/conversations/${chat.id}`, { method: "DELETE" });
            if (state.conversationId === chat.id) startNewConversation();
            loadConversations();
        });

        row.append(btn, del);
        el.recentChatList.appendChild(row);
    });
    if (el.recentChatEmpty) {
        el.recentChatEmpty.hidden = state.conversations.length > 0;
    }
}

async function openSavedConversation(id) {
    try {
        const conv = await apiFetch(`/api/conversations/${id}`);
        state.conversationId = conv.id;
        state.documentSessionId = conv.document_session_id || null;
        state.history = conv.messages || [];
        switchView("core");
        showConversation();
        el.messages.replaceChildren();
        state.history.forEach((m) => {
            createMessage(m.role, m.content, { artifact: m.metadata?.artifact });
        });
        renderRecentChats();
    } catch (err) {
        setVoiceStatus(err.message);
    }
}

function startNewConversation() {
    state.conversationId = null;
    state.documentSessionId = null;
    state.history = [];
    switchView("core");
    showWelcome();
    renderRecentChats();
}

// ==========================================================
// Voice Engine: Female Voice TTS + Push-to-Talk + "Hey VELORA" Wake Word
// ==========================================================

const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let wakeRecognition = null;
let cachedFemaleVoice = null;

function setVoiceStatus(msg) {
    if (el.voiceStatus) el.voiceStatus.textContent = msg;
}

function pickFemaleVoice() {
    if (!("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (!voices.length) return null;

    const preferredExact = [
        "Microsoft Aria Online (Natural) - English (United States)",
        "Microsoft Jenny Online (Natural) - English (United States)",
        "Microsoft Sonia Online (Natural) - English (United Kingdom)",
        "Microsoft Libby Online (Natural) - English (United Kingdom)",
        "Microsoft Neerja Online (Natural) - English (India)",
        "Microsoft Natasha Online (Natural) - English (Australia)",
        "Google UK English Female",
        "Google US English",
        "Microsoft Zira - English (United States)",
        "Microsoft Hazel - English (United Kingdom)",
        "Microsoft Heera - English (India)",
        "Samantha",
        "Victoria",
        "Karen",
    ];
    for (const targetName of preferredExact) {
        const found = voices.find((v) => v.name === targetName);
        if (found) return found;
    }

    const femaleRegex = /female|woman|aria|jenny|zira|hazel|sonia|libby|natasha|neerja|heera|veena|raveena|samantha|victoria|karen|tessa|fiona|claire|serena|ava|allison/i;
    const maleRegex = /\b(david|mark|george|daniel|alex|ravi|hemant|guy|ryan|eric|christopher|steffan|andrew|brian|james|prabhat|william|thomas)\b/i;

    const enFemale = voices.find((v) => /^en/i.test(v.lang) && femaleRegex.test(v.name));
    if (enFemale) return enFemale;

    const enNonMale = voices.find((v) => /^en/i.test(v.lang) && !maleRegex.test(v.name));
    if (enNonMale) return enNonMale;

    return voices.find((v) => /^en/i.test(v.lang)) || voices[0];
}

if ("speechSynthesis" in window) {
    cachedFemaleVoice = pickFemaleVoice();
    window.speechSynthesis.addEventListener("voiceschanged", () => {
        cachedFemaleVoice = pickFemaleVoice();
    });
}

function updateSpeechButtonUI() {
    if (!el.speechToggle) return;
    el.speechToggle.classList.toggle("active", state.speakReplies);
    el.speechToggle.setAttribute("aria-pressed", String(state.speakReplies));
    if (el.speechToggleLabel) {
        el.speechToggleLabel.textContent = state.speakReplies ? "Female voice on" : "Voice off";
    }
}

function updateWakeWordUI() {
    if (!el.wakeWordPill) return;
    el.wakeWordPill.setAttribute("aria-pressed", String(state.wakeWordEnabled));
    const txt = el.wakeWordPill.querySelector("span:last-child");
    if (txt) {
        txt.textContent = state.wakeWordEnabled ? 'Hey VELORA: Listening' : 'Hey VELORA: Off';
    }
}

function speakText(text, onFinished) {
    if (!state.speakReplies || !("speechSynthesis" in window)) {
        if (onFinished) onFinished();
        return;
    }
    const engine = window.speechSynthesis;
    engine.cancel();
    const clean = parseSearchReply(text).answer.slice(0, 650);
    if (!clean.trim()) {
        if (onFinished) onFinished();
        return;
    }

    cachedFemaleVoice = pickFemaleVoice() || cachedFemaleVoice;
    const utter = new SpeechSynthesisUtterance(clean);
    if (cachedFemaleVoice) {
        utter.voice = cachedFemaleVoice;
        utter.lang = cachedFemaleVoice.lang || "en-US";
    } else {
        utter.lang = "en-US";
    }
    utter.rate = 1.0;
    utter.pitch = 1.08;

    utter.onstart = () => {
        state.isSpeaking = true;
        try { wakeRecognition?.stop(); } catch {}
        updateOrbState();
    };
    utter.onend = () => {
        state.isSpeaking = false;
        updateOrbState();
        if (onFinished) onFinished();
        if (state.wakeWordEnabled && !state.isListening) {
            setTimeout(startWakeWordLoop, 350);
        }
    };
    utter.onerror = () => {
        state.isSpeaking = false;
        updateOrbState();
        if (onFinished) onFinished();
    };
    engine.speak(utter);
}

function setupSpeechRecognition() {
    if (!SpeechRecognitionAPI) {
        if (el.micButton) el.micButton.disabled = true;
        setVoiceStatus("Speech input requires Chrome/Edge over HTTPS or localhost.");
        return;
    }

    recognition = new SpeechRecognitionAPI();
    recognition.lang = "en-US";
    recognition.continuous = false;
    recognition.interimResults = true;

    let finalText = "";

    recognition.onstart = () => {
        finalText = "";
        state.isListening = true;
        updateOrbState();
        startMicVisualizer();
        el.micButton?.classList.add("listening");
        if (el.micLabel) el.micLabel.textContent = "Listening...";
        setVoiceStatus("Listening... speak your command now.");
    };

    recognition.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
            const t = event.results[i][0].transcript;
            if (event.results[i].isFinal) finalText += " " + t;
            else interim += " " + t;
        }
        const combined = `${finalText} ${interim}`.trim();
        if (el.input && combined) el.input.value = combined;
    };

    recognition.onerror = (e) => {
        setVoiceStatus(`Mic notice: ${e.error}`);
    };

    recognition.onend = () => {
        state.isListening = false;
        stopMicVisualizer();
        updateOrbState();
        el.micButton?.classList.remove("listening");
        if (el.micLabel) el.micLabel.textContent = "Speak";

        const cmd = finalText.trim() || el.input?.value.trim() || "";
        if (cmd) {
            setVoiceStatus(`Executed voice command: "${cmd}"`);
            sendMessage(cmd);
        } else {
            setVoiceStatus("Voice neural link ready.");
            if (state.wakeWordEnabled && !state.isSpeaking) {
                setTimeout(startWakeWordLoop, 450);
            }
        }
    };
}

const WAKE_WORD_REGEX = /\b(?:hey\s+|ok\s+|hi\s+)?(?:velora|valora|veloura|villora|belora|elora|alora|flora|laura)\b[,:\s]*(.*)$/i;

function startWakeWordLoop() {
    if (!SpeechRecognitionAPI || !state.wakeWordEnabled || state.isListening || state.isSpeaking) return;
    try {
        if (wakeRecognition) {
            try { wakeRecognition.abort(); } catch {}
        }
        wakeRecognition = new SpeechRecognitionAPI();
        wakeRecognition.lang = "en-US";
        wakeRecognition.continuous = true;
        wakeRecognition.interimResults = true;

        wakeRecognition.onresult = (event) => {
            for (let i = event.resultIndex; i < event.results.length; i += 1) {
                const res = event.results[i];
                const transcript = (res[0]?.transcript || "").trim();
                const match = transcript.match(WAKE_WORD_REGEX);
                if (!match) continue;

                // Wait for final phrase if user is still speaking command after "Hey VELORA"
                if (!res.isFinal && match[1].trim().length > 0) continue;

                const command = match[1].trim();
                try { wakeRecognition.stop(); } catch {}
                playFuturisticChime();

                if (command) {
                    setVoiceStatus(`"Hey VELORA" → "${command}"`);
                    sendMessage(command);
                } else {
                    setVoiceStatus('Yes? Listening for your command...');
                    const listenAfterPrompt = () => {
                        try { recognition?.start(); } catch {}
                    };
                    if (state.speakReplies) {
                        speakText("Yes, I'm listening.", listenAfterPrompt);
                    } else {
                        listenAfterPrompt();
                    }
                }
                return;
            }
        };

        wakeRecognition.onerror = (e) => {
            if (e.error === "not-allowed" || e.error === "service-not-allowed") {
                state.wakeWordEnabled = false;
                localStorage.setItem("velora_wake_word_v2", "false");
                updateWakeWordUI();
                setVoiceStatus("Microphone permission needed for 'Hey VELORA'.");
            }
        };

        wakeRecognition.onend = () => {
            if (state.wakeWordEnabled && !state.isListening && !state.isSpeaking) {
                setTimeout(startWakeWordLoop, 500);
            }
        };

        wakeRecognition.start();
        setVoiceStatus('Listening for "Hey VELORA"...');
    } catch {
        setTimeout(startWakeWordLoop, 900);
    }
}

function toggleWakeWord() {
    state.wakeWordEnabled = !state.wakeWordEnabled;
    localStorage.setItem("velora_wake_word_v2", String(state.wakeWordEnabled));
    updateWakeWordUI();
    if (state.wakeWordEnabled) {
        startWakeWordLoop();
    } else {
        try { wakeRecognition?.abort(); } catch {}
        setVoiceStatus("Hey VELORA paused.");
    }
}

el.micButton?.addEventListener("click", () => {
    if (!recognition) return;
    if (state.isListening) {
        recognition.stop();
        return;
    }
    try { wakeRecognition?.abort(); } catch {}
    playFuturisticChime();
    if (el.input) el.input.value = "";
    recognition.start();
});

el.speechToggle?.addEventListener("click", () => {
    state.speakReplies = !state.speakReplies;
    localStorage.setItem("velora_speak_replies_v2", String(state.speakReplies));
    if (!state.speakReplies && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        state.isSpeaking = false;
    }
    updateSpeechButtonUI();
    if (state.speakReplies) {
        speakText("Female voice active.");
    }
});

el.wakeWordPill?.addEventListener("click", toggleWakeWord);
el.researchModePill?.addEventListener("click", () => {
    state.deepResearchMode = !state.deepResearchMode;
    el.researchModePill.setAttribute("aria-pressed", String(state.deepResearchMode));
});

updateSpeechButtonUI();
updateWakeWordUI();

// ==========================================================
// Document & File Intelligence
// ==========================================================

async function uploadAndAnalyze(file, question) {
    if (!file) return;
    switchView("core");
    showConversation();
    createMessage("user", `Analyze document: ${file.name}\n${question || "Summarize key points"}`);
    setSendingState(true);
    const typing = createMessage("assistant", "", { typing: true });

    try {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("question", question || "");
        const data = await apiFetch("/api/documents/analyze", { method: "POST", body: fd });
        typing.remove();
        state.documentSessionId = data.session_id;
        createMessage("assistant", data.reply);
        speakText(data.reply);
    } catch (err) {
        typing.remove();
        createMessage("assistant", `Document analysis error: ${err.message}`);
    } finally {
        setSendingState(false);
    }
}

el.documentButton?.addEventListener("click", () => el.documentInput?.click());
el.documentInput?.addEventListener("change", () => {
    const file = el.documentInput.files?.[0];
    if (file) setVoiceStatus(`Attached: ${file.name} — type a question or press Execute.`);
});

document.getElementById("files-view-analyze-btn")?.addEventListener("click", () => {
    const file = document.getElementById("files-view-input")?.files?.[0];
    const q = document.getElementById("files-view-question")?.value || "";
    if (file) uploadAndAnalyze(file, q);
});

async function loadLocalFiles(query) {
    const list = document.getElementById("local-files-results");
    if (!list) return;
    list.innerHTML = `<div class="muted-copy">Scanning local folders...</div>`;
    try {
        const data = await apiFetch(`/api/files/search?q=${encodeURIComponent(query)}`);
        list.replaceChildren();
        if (!data.files.length) {
            list.innerHTML = `<div class="muted-copy">No matching files found on Desktop, Documents, or Downloads.</div>`;
            return;
        }
        data.files.forEach((f) => {
            const item = document.createElement("div");
            item.className = "stack-item";
            const kb = Math.max(1, Math.round(f.size_bytes / 1024));
            item.innerHTML = `
                <div style="min-width:0;flex:1;">
                    <strong>${f.name}</strong>
                    <div class="muted-copy" style="margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${f.folder} • ${kb} KB • ${f.path}</div>
                </div>`;
            if (f.supported) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "hud-chip-btn accent";
                btn.textContent = "Analyze AI";
                btn.addEventListener("click", async () => {
                    switchView("core");
                    showConversation();
                    createMessage("user", `Analyze local file: ${f.name}`);
                    const typing = createMessage("assistant", "", { typing: true });
                    try {
                        const res = await apiFetch("/api/files/analyze-local", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ path: f.path, question: "" }),
                        });
                        typing.remove();
                        state.documentSessionId = res.session_id;
                        createMessage("assistant", res.reply);
                    } catch (err) {
                        typing.remove();
                        createMessage("assistant", `Error: ${err.message}`);
                    }
                });
                item.appendChild(btn);
            }
            list.appendChild(item);
        });
    } catch (err) {
        list.innerHTML = `<div class="muted-copy">${err.message}</div>`;
    }
}

async function loadDocSessions() {
    const list = document.getElementById("doc-sessions-list");
    if (!list) return;
    try {
        const data = await apiFetch("/api/documents/sessions");
        list.replaceChildren();
        data.sessions.forEach((s) => {
            const item = document.createElement("div");
            item.className = "stack-item";
            item.innerHTML = `<span><strong>${s.filename}</strong> (${Math.round(s.chars / 1000)}k chars)</span>`;
            list.appendChild(item);
        });
    } catch {}
}

document.getElementById("local-file-search-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    loadLocalFiles(document.getElementById("local-file-query")?.value || "");
});

// ==========================================================
// Unified Dashboard, Briefing, Automation & Reminders
// ==========================================================

async function loadDashboard() {
    try {
        const data = await apiFetch("/api/dashboard");
        const t = data.telemetry;
        document.getElementById("telemetry-host").textContent = `${t.hostname} (${t.os})`;
        document.getElementById("telemetry-ip").textContent = `LAN ${t.lan_ip}`;
        document.getElementById("tel-cpu").textContent = `${t.cpu_percent}%`;
        document.getElementById("bar-cpu").style.width = `${t.cpu_percent}%`;
        document.getElementById("tel-ram").textContent = `${t.memory_percent}% (${t.memory_used_gb}/${t.memory_total_gb} GB)`;
        document.getElementById("bar-ram").style.width = `${t.memory_percent}%`;
        document.getElementById("tel-disk").textContent = `${t.disk_percent}%`;
        document.getElementById("bar-disk").style.width = `${t.disk_percent}%`;
        document.getElementById("tel-battery").textContent = t.battery_percent !== null
            ? `Battery: ${t.battery_percent}% ${t.battery_plugged ? "⚡" : ""}`
            : "Power: AC Workstation";
        document.getElementById("tel-uptime").textContent = `Uptime: ${t.uptime_label}`;

        const procList = document.getElementById("process-list");
        procList.replaceChildren();
        data.processes.forEach((p) => {
            const row = document.createElement("div");
            row.className = "process-row";
            row.innerHTML = `<span>${p.name}</span><span>${p.memory_percent}% RAM</span>`;
            procList.appendChild(row);
        });

        renderReminders(data.reminders || []);
    } catch {}
}

function renderReminders(reminders) {
    const list = document.getElementById("reminder-list");
    if (!list) return;
    list.replaceChildren();
    if (!reminders.length) {
        list.innerHTML = `<div class="muted-copy">No reminders queued. Say "Remind me to..." anytime.</div>`;
        return;
    }
    reminders.forEach((r) => {
        const item = document.createElement("div");
        item.className = "stack-item" + (r.completed ? " done" : "");
        const span = document.createElement("span");
        span.textContent = r.title;
        span.style.cursor = "pointer";
        span.addEventListener("click", async () => {
            await apiFetch(`/api/reminders/${r.id}/toggle`, { method: "POST" });
            loadDashboard();
        });
        const del = document.createElement("button");
        del.className = "recent-chat-del";
        del.textContent = "✕";
        del.addEventListener("click", async () => {
            await apiFetch(`/api/reminders/${r.id}`, { method: "DELETE" });
            loadDashboard();
        });
        item.append(span, del);
        list.appendChild(item);
    });
}

document.getElementById("reminder-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const inp = document.getElementById("reminder-input");
    if (!inp?.value.trim()) return;
    await apiFetch("/api/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: inp.value.trim() }),
    });
    inp.value = "";
    loadDashboard();
});

async function loadBriefing() {
    const sumEl = document.getElementById("briefing-summary");
    if (sumEl) sumEl.textContent = "Synchronizing weather, news headlines, reminders & telemetry...";
    try {
        const b = await apiFetch("/api/briefing");
        document.getElementById("briefing-greeting").textContent = b.greeting;
        document.getElementById("briefing-date").textContent = `${b.date_label} • ${b.time_label}`;
        document.getElementById("briefing-weather").textContent = b.weather?.available
            ? `${b.weather.location}: ${b.weather.temp_c}°C (${b.weather.condition})`
            : "Weather offline";
        document.getElementById("briefing-summary").textContent = b.summary_text;

        const hl = document.getElementById("briefing-headlines");
        hl.replaceChildren();
        (b.headlines || []).forEach((h) => {
            const card = document.createElement("div");
            card.className = "headline-item";
            if (h.url) {
                const a = document.createElement("a");
                a.href = h.url;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                a.textContent = h.title;
                card.appendChild(a);
            } else {
                card.textContent = h.title;
            }
            hl.appendChild(card);
        });
    } catch (err) {
        if (sumEl) sumEl.textContent = err.message;
    }
}

document.getElementById("refresh-briefing-btn")?.addEventListener("click", loadBriefing);
document.getElementById("refresh-dashboard-btn")?.addEventListener("click", loadDashboard);
document.getElementById("speak-briefing-btn")?.addEventListener("click", () => {
    state.speakReplies = true;
    const text = document.getElementById("briefing-summary")?.textContent || "";
    speakText(text);
});
el.quickBriefingBtn?.addEventListener("click", () => switchView("dashboard"));

document.querySelectorAll("[data-auto]").forEach((btn) => {
    btn.addEventListener("click", async () => {
        const action = btn.dataset.auto;
        const target = btn.dataset.target || "";
        const res = await apiFetch("/api/automation/execute", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                action,
                params: target ? { target } : {},
                confirm: action === "lock_pc" ? window.confirm("Lock your PC workstation now?") : false,
            }),
        });
        if (res.artifact?.url) {
            switchView("core");
            showConversation();
            createMessage("assistant", res.reply, { artifact: res.artifact });
        } else {
            setVoiceStatus(res.reply);
        }
    });
});

// ==========================================================
// PC <-> Android Application Link & WebSocket Bridge
// ==========================================================

let lastPairData = null;
let qrPreferHttps = false;

function renderQrFromPairData() {
    if (!lastPairData) return;
    const img = document.getElementById("pair-qr-img");
    const pin = document.getElementById("pair-pin-display");
    const urls = document.getElementById("pair-urls");
    const btnHttp = document.getElementById("qr-mode-http");
    const btnHttps = document.getElementById("qr-mode-https");

    const qrTarget = qrPreferHttps ? lastPairData.https_url : lastPairData.http_url;
    btnHttp?.classList.toggle("accent", !qrPreferHttps);
    btnHttps?.classList.toggle("accent", qrPreferHttps);

    if (img) {
        img.src = `/api/link/qr?url=${encodeURIComponent(qrTarget)}&t=${Date.now()}`;
        img.hidden = false;
    }
    if (pin) pin.textContent = lastPairData.code;
    if (urls) {
        urls.innerHTML = `<div>Instant Link (No Cert Prompt): <a href="${lastPairData.http_url}" target="_blank">${lastPairData.http_url}</a></div>
                          <div>HTTPS Voice Mode: <a href="${lastPairData.https_url}" target="_blank">${lastPairData.https_url}</a></div>`;
    }
}

async function checkLinkDiagnostics() {
    const banner = document.getElementById("firewall-banner");
    const bannerText = document.getElementById("firewall-banner-text");
    const fixBtn = document.getElementById("fix-firewall-btn");
    if (!banner || !bannerText || !fixBtn) return;

    try {
        const diag = await apiFetch("/api/link/diagnostics");
        banner.hidden = false;
        if (diag.firewall_configured) {
            banner.classList.add("ok");
            bannerText.textContent = `Windows Firewall Ready • LAN ${diag.lan_ip} (Ports ${diag.http_port} & ${diag.https_port} open)`;
            fixBtn.hidden = true;
        } else {
            banner.classList.remove("ok");
            bannerText.textContent = `Windows Firewall has no inbound rule for ports ${diag.http_port}/${diag.https_port}. Your phone cannot reach PC until allowed.`;
            fixBtn.hidden = false;
        }

        const upBox = document.getElementById("https-upgrade-box");
        const upBtn = document.getElementById("https-upgrade-btn");
        if (upBox && upBtn && window.location.protocol === "http:" && DEVICE_PLATFORM === "android" && state.token) {
            upBox.hidden = false;
            upBtn.onclick = () => {
                window.location.href = `https://${diag.lan_ip}:${diag.https_port}/?token=${encodeURIComponent(state.token)}`;
            };
        }
    } catch {}
}

async function generatePairingCode() {
    try {
        lastPairData = await apiFetch("/api/link/code", { method: "POST" });
        renderQrFromPairData();
        checkLinkDiagnostics();
    } catch (err) {
        setVoiceStatus(err.message);
    }
}

async function pairDeviceWithCode(code, deviceName) {
    const res = await fetch("/api/link/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            code: code.trim(),
            device_name: deviceName || (DEVICE_PLATFORM === "android" ? "Android Phone" : "Remote Client"),
            platform: DEVICE_PLATFORM === "android" ? "Android App" : "Web App",
        }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Pairing failed.");

    state.token = data.device_token;
    localStorage.setItem(TOKEN_STORAGE_KEY, data.device_token);
    localStorage.setItem(DEVICE_NAME_KEY, deviceName || "Android App");
    connectDeviceWebSocket();
    await loadCurrentUser();
    loadConversations();
    loadDevices();
    setVoiceStatus("Device paired & linked to VELORA PC!");
}

document.getElementById("generate-pair-btn")?.addEventListener("click", generatePairingCode);
document.getElementById("qr-mode-http")?.addEventListener("click", () => {
    qrPreferHttps = false;
    renderQrFromPairData();
});
document.getElementById("qr-mode-https")?.addEventListener("click", () => {
    qrPreferHttps = true;
    renderQrFromPairData();
});
document.getElementById("fix-firewall-btn")?.addEventListener("click", async () => {
    const btn = document.getElementById("fix-firewall-btn");
    if (btn) btn.disabled = true;
    try {
        const res = await apiFetch("/api/link/firewall", { method: "POST" });
        setVoiceStatus(res.message);
        await checkLinkDiagnostics();
    } catch (err) {
        alert(err.message);
    } finally {
        if (btn) btn.disabled = false;
    }
});
document.getElementById("refresh-devices-btn")?.addEventListener("click", () => {
    loadDevices();
    checkLinkDiagnostics();
});
document.getElementById("manual-pair-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = document.getElementById("manual-pair-code")?.value || "";
    const name = document.getElementById("manual-device-name")?.value || "Android Phone";
    try {
        await pairDeviceWithCode(code, name);
    } catch (err) {
        alert(err.message);
    }
});

async function loadDevices() {
    try {
        const data = await apiFetch("/api/link/devices");
        const online = data.online || [];
        const devices = data.devices || [];

        if (el.navLinkBadge) el.navLinkBadge.textContent = String(online.length);

        const onlineList = document.getElementById("online-devices-list");
        if (onlineList) {
            onlineList.replaceChildren();
            if (!online.length) {
                onlineList.innerHTML = `<div class="muted-copy">No remote nodes connected yet.</div>`;
            } else {
                online.forEach((d) => {
                    const row = document.createElement("div");
                    row.className = "stack-item";
                    const bat = d.battery != null ? ` • 🔋 ${d.battery}%` : "";
                    row.innerHTML = `<span><strong style="color:var(--green)">●</strong> ${d.device_name} (${d.platform})${bat}</span>
                                     <span class="mono-badge">${d.device_id}</span>`;
                    onlineList.appendChild(row);
                });
            }
        }

        const table = document.getElementById("paired-devices-table");
        if (table) {
            table.replaceChildren();
            if (!devices.length) {
                table.innerHTML = `<div class="muted-copy">No mobile devices paired yet.</div>`;
            } else {
                devices.forEach((d) => {
                    const row = document.createElement("div");
                    row.className = "stack-item";
                    row.innerHTML = `<span>${d.online ? "🟢" : "⚪"} <strong>${d.device_name}</strong> (${d.platform})</span>`;
                    const rev = document.createElement("button");
                    rev.className = "hud-chip-btn";
                    rev.textContent = "Revoke";
                    rev.addEventListener("click", async () => {
                        await apiFetch(`/api/link/devices/${d.id}`, { method: "DELETE" });
                        loadDevices();
                    });
                    row.appendChild(rev);
                    table.appendChild(row);
                });
            }
        }
    } catch {}
}

function connectDeviceWebSocket() {
    if (state.ws && state.ws.readyState <= 1) return;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const name = localStorage.getItem(DEVICE_NAME_KEY) || (DEVICE_PLATFORM === "android" ? "Android VELORA App" : "PC Desktop App");
    const qs = new URLSearchParams({
        platform: DEVICE_PLATFORM,
        device_name: name,
    });
    if (state.token) qs.set("token", state.token);

    const ws = new WebSocket(`${proto}://${window.location.host}/ws/device?${qs.toString()}`);
    state.ws = ws;

    ws.onopen = async () => {
        let batteryPct = null;
        try {
            if (navigator.getBattery) {
                const bat = await navigator.getBattery();
                batteryPct = Math.round(bat.level * 100);
            }
        } catch {}
        ws.send(JSON.stringify({ type: "heartbeat", battery: batteryPct }));
    };

    ws.onmessage = (event) => {
        try {
            const msg = JSON.parse(event.data);
            if (msg.type === "presence") {
                if (el.navLinkBadge) el.navLinkBadge.textContent = String((msg.online_devices || []).length);
                if (state.activeView === "link") loadDevices();
            } else if (msg.type === "android_intent") {
                executeAndroidIntent(msg.intent, true);
            } else if (msg.type === "remote_command") {
                handleIncomingRemoteCommand(msg);
            }
        } catch {}
    };

    ws.onclose = () => {
        state.ws = null;
        setTimeout(connectDeviceWebSocket, 5000);
    };
}

function handleIncomingRemoteCommand(msg) {
    const cmd = msg.command;
    const payload = msg.payload || {};
    const text = msg.text || payload.text || "";

    if (cmd === "ping_phone") {
        playFuturisticChime();
        if (navigator.vibrate) navigator.vibrate([250, 120, 250, 120, 400]);
        setVoiceStatus(text || "PC is pinging this device!");
        alert(text || "VELORA PC Ping!");
    } else if (cmd === "speak" && text) {
        const prev = state.speakReplies;
        state.speakReplies = true;
        speakText(text);
        state.speakReplies = prev;
    } else if (cmd === "open_url" && payload.url) {
        window.open(payload.url, "_blank", "noopener,noreferrer");
    } else if ((cmd === "send_to_phone" || cmd === "clipboard") && text) {
        navigator.clipboard?.writeText(text).catch(() => {});
        switchView("core");
        showConversation();
        createMessage("assistant", `Received from ${msg.from_device || "Linked PC"}:\n${text}`);
    }
}

async function relayToAndroid(command, payload = {}) {
    const res = await apiFetch("/api/link/relay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command, target_platform: "android", payload }),
    });
    setVoiceStatus(res.delivered ? `Delivered '${command}' to Android app.` : "No Android app connected online.");
}

document.getElementById("relay-ping-phone")?.addEventListener("click", () => relayToAndroid("ping_phone", { text: "VELORA PC Link Ping!" }));
document.getElementById("relay-speak-phone")?.addEventListener("click", () => {
    const txt = prompt("Enter message for VELORA to speak on your Android phone:", "Hello from your PC!");
    if (txt) relayToAndroid("speak", { text: txt });
});
document.getElementById("relay-url-phone")?.addEventListener("click", () => {
    const url = prompt("Enter URL to open on Android:", "https://");
    if (url) relayToAndroid("open_url", { url });
});
document.getElementById("relay-clipboard-phone")?.addEventListener("click", async () => {
    const txt = prompt("Text to push to Android phone:");
    if (txt) relayToAndroid("clipboard", { text: txt });
});

document.getElementById("mobile-call-btn")?.addEventListener("click", () => {
    const num = prompt("Phone number to call on Android:");
    if (num) sendMessage(`call ${num}`);
});
document.getElementById("mobile-whatsapp-btn")?.addEventListener("click", () => {
    const num = prompt("WhatsApp number with country code (e.g. 919876543210):");
    const msg = num ? prompt("Message:") : "";
    if (num) sendMessage(`whatsapp ${num} ${msg || "Hello"}`);
});
document.getElementById("mobile-maps-btn")?.addEventListener("click", () => {
    const place = prompt("Destination for Google Maps navigation:");
    if (place) sendMessage(`navigate to ${place}`);
});
document.getElementById("mobile-screenshot-pc")?.addEventListener("click", () => sendMessage("take a screenshot"));

// ==========================================================
// Memory Vault, Multi-User Auth & Security Audit
// ==========================================================

async function loadCurrentUser() {
    try {
        const data = await apiFetch("/api/auth/me");
        state.currentUser = data.user;
        if (el.profileName) el.profileName.textContent = data.user.display_name;
        if (el.profileAvatar) el.profileAvatar.textContent = (data.user.display_name || "U")[0].toUpperCase();
        if (el.profileRole) el.profileRole.textContent = `${data.user.role.toUpperCase()} • ${data.user.has_password ? "LOCKED" : "OPEN"}`;

        document.getElementById("pref-display-name").value = data.user.display_name || "";
        document.getElementById("pref-city").value = data.user.preferences?.city || "auto";
        document.getElementById("pref-safe-mode").checked = data.user.preferences?.safe_mode !== false;
        return true;
    } catch {
        return false;
    }
}

async function loadMemories() {
    const list = document.getElementById("memory-list");
    if (!list) return;
    try {
        const data = await apiFetch("/api/memories");
        list.replaceChildren();
        if (!data.memories.length) {
            list.innerHTML = `<div class="muted-copy">Say "Remember that..." in chat or add facts here.</div>`;
            return;
        }
        data.memories.forEach((m) => {
            const row = document.createElement("div");
            row.className = "stack-item";
            row.innerHTML = `<span>[${m.category}] ${m.content}</span>`;
            const del = document.createElement("button");
            del.className = "recent-chat-del";
            del.textContent = "✕";
            del.addEventListener("click", async () => {
                await apiFetch(`/api/memories/${m.id}`, { method: "DELETE" });
                loadMemories();
            });
            row.appendChild(del);
            list.appendChild(row);
        });
    } catch {}
}

document.getElementById("memory-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const inp = document.getElementById("memory-input");
    if (!inp?.value.trim()) return;
    await apiFetch("/api/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: inp.value.trim(), category: "manual", importance: 4 }),
    });
    inp.value = "";
    loadMemories();
});

document.getElementById("prefs-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
        display_name: document.getElementById("pref-display-name")?.value,
        city: document.getElementById("pref-city")?.value,
        safe_mode: document.getElementById("pref-safe-mode")?.checked,
    };
    const pin = document.getElementById("pref-new-pin")?.value;
    if (pin !== undefined && pin !== "") {
        payload.new_password = pin;
    }
    try {
        await apiFetch("/api/auth/preferences", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        document.getElementById("pref-new-pin").value = "";
        await loadCurrentUser();
        setVoiceStatus("Security policy and preferences saved.");
    } catch (err) {
        alert(err.message);
    }
});

async function loadSecurityAudit() {
    const list = document.getElementById("audit-log-list");
    if (!list) return;
    try {
        const data = await apiFetch("/api/security/audit");
        list.replaceChildren();
        data.logs.forEach((log) => {
            const row = document.createElement("div");
            row.className = "stack-item";
            row.innerHTML = `<span><strong>${log.action}</strong> (${log.actor_device}) → ${log.target || "-"}</span>
                             <span class="mono-badge">${log.status}</span>`;
            list.appendChild(row);
        });
    } catch {}
}

document.getElementById("refresh-security-btn")?.addEventListener("click", () => {
    loadDevices();
    loadSecurityAudit();
});

async function openAuthModal() {
    if (!el.authModal) return;
    el.authModal.hidden = false;
    try {
        const res = await fetch("/api/auth/users");
        const data = await res.json();
        const container = document.getElementById("user-profiles-list");
        container.replaceChildren();
        (data.users || []).forEach((u) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "hud-chip-btn";
            btn.textContent = `${u.display_name} (@${u.username})${u.has_password ? " 🔒" : ""}`;
            btn.addEventListener("click", () => {
                document.getElementById("auth-username").value = u.username;
                if (!u.has_password) {
                    document.getElementById("auth-password").value = "";
                    document.getElementById("login-form").requestSubmit();
                }
            });
            container.appendChild(btn);
        });
    } catch {}
}

el.profilePill?.addEventListener("click", openAuthModal);
document.getElementById("open-auth-modal-btn")?.addEventListener("click", openAuthModal);
document.getElementById("close-auth-modal")?.addEventListener("click", () => {
    if (el.authModal) el.authModal.hidden = true;
});

document.getElementById("modal-pair-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = document.getElementById("modal-pair-code")?.value || "";
    const name = document.getElementById("modal-pair-name")?.value || "Android Phone";
    try {
        await pairDeviceWithCode(code, name);
        if (el.authModal) el.authModal.hidden = true;
        playFuturisticChime();
        if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
    } catch (err) {
        alert(err.message);
    }
});

document.getElementById("login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
        const res = await fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                username: document.getElementById("auth-username").value,
                password: document.getElementById("auth-password").value,
                device_name: DEVICE_PLATFORM === "android" ? "Android Browser" : "VELORA Desktop",
                device_type: DEVICE_PLATFORM,
            }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Login failed");
        state.token = data.token;
        localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
        el.authModal.hidden = true;
        await loadCurrentUser();
        loadConversations();
        connectDeviceWebSocket();
    } catch (err) {
        alert(err.message);
    }
});

document.getElementById("register-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
        const res = await fetch("/api/auth/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                username: document.getElementById("reg-username").value,
                display_name: document.getElementById("reg-display").value,
                password: document.getElementById("reg-password").value,
            }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Registration failed");
        state.token = data.token;
        localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
        el.authModal.hidden = true;
        await loadCurrentUser();
        loadConversations();
    } catch (err) {
        alert(err.message);
    }
});

// ==========================================================
// Composer, PWA Install & Boot Sequence
// ==========================================================

el.form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const file = el.documentInput?.files?.[0];
    if (file) {
        uploadAndAnalyze(file, el.input?.value || "");
        el.documentInput.value = "";
        return;
    }
    sendMessage(el.input?.value || "");
});

el.input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        el.form?.requestSubmit();
    }
});

el.input?.addEventListener("input", () => {
    el.input.style.height = "auto";
    el.input.style.height = `${Math.min(el.input.scrollHeight, 160)}px`;
});

el.newChatButton?.addEventListener("click", startNewConversation);
document.querySelectorAll(".suggestion[data-prompt]").forEach((btn) => {
    btn.addEventListener("click", () => sendMessage(btn.dataset.prompt || ""));
});

window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (el.installAppBtn) el.installAppBtn.hidden = false;
});

el.installAppBtn?.addEventListener("click", async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    el.installAppBtn.hidden = true;
});

if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
}

async function bootVelora() {
    startOrbAnimation();
    setupSpeechRecognition();
    await checkHealth();
    setInterval(checkHealth, 15000);

    // Handle QR-code auto-pairing (?pair=123456) or HTTP->HTTPS token handoff (?token=...)
    const params = new URLSearchParams(window.location.search);
    const tokenParam = params.get("token");
    if (tokenParam) {
        state.token = tokenParam;
        localStorage.setItem(TOKEN_STORAGE_KEY, tokenParam);
        window.history.replaceState({}, document.title, "/");
    }

    const pairCode = params.get("pair");
    if (pairCode) {
        try {
            await pairDeviceWithCode(pairCode, DEVICE_PLATFORM === "android" ? "Android Phone" : "Mobile Browser");
            window.history.replaceState({}, document.title, "/");
            playFuturisticChime();
            if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
        } catch (err) {
            setVoiceStatus(`Pairing code expired or invalid: ${err.message}`);
        }
    }

    const ok = await loadCurrentUser();
    if (ok) {
        loadConversations();
        connectDeviceWebSocket();
    }
    if (state.wakeWordEnabled) {
        startWakeWordLoop();
    }
}

bootVelora();
