"use strict";

const elements = {
    welcome: document.getElementById("welcome"),
    orb: document.querySelector(".orb"),
    messages: document.getElementById("messages"),
    form: document.getElementById("chat-form"),
    input: document.getElementById("message-input"),
    sendButton: document.getElementById("send-button"),
    newChatButton: document.getElementById("new-chat"),
    connectionStatus: document.getElementById("connection-status"),
    connectionIndicator: document.getElementById("connection-indicator"),
    topStatus: document.getElementById("top-status"),
    topStatusDot: document.getElementById("top-status-dot"),
    micButton: document.getElementById("mic-button"),
    micLabel: document.getElementById("mic-label"),
    speechToggle: document.getElementById("speech-toggle"),
    speechToggleLabel: document.getElementById("speech-toggle-label"),
    voiceStatus: document.getElementById("voice-status"),
    documentButton: document.getElementById("document-button"),
    documentInput: document.getElementById("document-input"),
};

const STORAGE_KEY = "velora_conversation_v1";
const CHATS_STORAGE_KEY = "velora_saved_chats_v1";
const MAX_STORED_MESSAGES = 40;

let conversationHistory = [];
let savedConversations = [];
let activeConversationId = null;
let isSending = false;
let healthCheckTimer = null;
let recognition = null;
let isListening = false;
let speakReplies = false;

function updateOrbState() {
    const orb = elements.orb;
    if (!orb) return;

    orb.classList.remove("listening", "thinking", "speaking");

    if (isListening) {
        orb.classList.add("listening");
    } else if (isSending) {
        orb.classList.add("thinking");
    } else if (
        "speechSynthesis" in window &&
        window.speechSynthesis.speaking
    ) {
        orb.classList.add("speaking");
    }
}

const SpeechRecognitionAPI =
    window.SpeechRecognition || window.webkitSpeechRecognition;

function setVoiceStatus(message) {
    if (elements.voiceStatus) {
        elements.voiceStatus.textContent = message;
    }
}

function setConnectionStatus(online, message) {
    const statusClass = online ? "online" : "offline";

    if (elements.connectionStatus) {
        elements.connectionStatus.textContent = message;
    }

    if (elements.connectionIndicator) {
        elements.connectionIndicator.classList.remove(
            "online", "offline", "checking"
        );
        elements.connectionIndicator.classList.add(statusClass);
    }

    if (elements.topStatus) {
        elements.topStatus.textContent = online
            ? "Local AI connected"
            : "AI connection unavailable";
    }

    if (elements.topStatusDot) {
        elements.topStatusDot.classList.remove(
            "online", "offline", "checking"
        );
        elements.topStatusDot.classList.add(statusClass);
    }
}

async function checkHealth() {
    try {
        const response = await fetch("/api/health", {
            method: "GET",
            cache: "no-store",
        });

        if (!response.ok) {
            throw new Error(`Health check failed: ${response.status}`);
        }

        const data = await response.json();
        const online =
            data.status === "online" && data.ollama_available === true;

        setConnectionStatus(
            online,
            online ? "Local AI connected" : "API online - AI unavailable"
        );

        if (elements.topStatus) {
            elements.topStatus.textContent = online
                ? `Connected - ${data.python_ai_model || "Local model"}`
                : "Check Ollama connection";
        }
    } catch (error) {
        setConnectionStatus(false, "Backend unavailable");
        console.error("VELORA health check:", error);
    }
}

function scrollToLatest() {
    requestAnimationFrame(() => {
        if (elements.messages) {
            elements.messages.scrollTop = elements.messages.scrollHeight;
        }
    });
}

/* Only allow links to ordinary HTTP or HTTPS websites. */
function safeHttpUrl(value) {
    try {
        const url = new URL(value);

        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return null;
        }

        return url.href;
    } catch {
        return null;
    }
}

/*
 * Understand the backend's existing plain-text source format:
 *
 * Sources:
 * [1] Example article
 * https://example.com/article
 *
 * Also supports numbered titles and URLs on the same line.
 */
function parseSearchReply(reply) {
    const match = /\b(?:Web search results for:|Sources?\s*:)\s*/i.exec(reply);

    if (!match) {
        return { answer: reply, sources: [] };
    }

    const answer = reply.slice(0, match.index).trim();
    const sourceText = reply.slice(match.index + match[0].length);
    const lines = sourceText.split(/\r?\n/);
    const sources = [];
    let pendingTitle = "";

    function addSource(title, rawUrl) {
        const url = safeHttpUrl(rawUrl.replace(/[),.;]+$/, ""));

        if (!url) {
            return;
        }

        sources.push({
            title: title.trim() || new URL(url).hostname,
            url,
        });
    }

    for (const originalLine of lines) {
        const line = originalLine.trim();

        if (!line) {
            continue;
        }

        // Numbered title followed by a URL on the same line.
        const inlineMatch = line.match(
            /^(?:\[\d+\]|\d+[.)])\s*(.*?)\s+(https?:\/\/\S+)$/i
        );

        if (inlineMatch) {
            addSource(inlineMatch[1], inlineMatch[2]);
            pendingTitle = "";
            continue;
        }

        // A URL on its own line belongs to the preceding title.
        const urlMatch = line.match(/https?:\/\/\S+/i);

        if (urlMatch) {
            const rawUrl = urlMatch[0];
            const titleFromLine = line
                .replace(rawUrl, "")
                .replace(/^\s*(?:\[\d+\]|\d+[.)])\s*/, "")
                .replace(/[\s\-â€“â€”:|]+$/, "")
                .trim();

            addSource(titleFromLine || pendingTitle, rawUrl);
            pendingTitle = "";
            continue;
        }

        // Ignore standalone headings that some backends may include.
        if (/^(web sources|search results|references)\s*:?\s*$/i.test(line)) {
            continue;
        }

        // Save the title until its URL appears.
        pendingTitle = line
            .replace(/^\s*(?:\[\d+\]|\d+[.)])\s*/, "")
            .trim();
    }

    // If no usable links were found, keep the original reply visible.
    if (sources.length === 0) {
        return { answer: reply, sources: [] };
    }

    return { answer: answer || "Here are the search results.", sources };
}

function createSourceCards(sources) {
    const container = document.createElement("section");
    container.className = "search-sources";
    container.setAttribute("aria-label", "Web search sources");

    const heading = document.createElement("div");
    heading.className = "search-sources-heading";
    heading.textContent = "WEB SOURCES";

    const list = document.createElement("div");
    list.className = "search-source-list";

    sources.forEach((source, index) => {
        const card = document.createElement("article");
        card.className = "search-source-card";

        const number = document.createElement("span");
        number.className = "search-source-number";
        number.textContent = String(index + 1).padStart(2, "0");

        const details = document.createElement("div");
        details.className = "search-source-details";

        const link = document.createElement("a");
        link.className = "search-source-title";
        link.href = source.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = source.title;

        const domain = document.createElement("div");
        domain.className = "search-source-domain";

        try {
            domain.textContent = new URL(source.url).hostname;
        } catch {
            domain.textContent = "External source";
        }

        details.append(link, domain);

        const openIcon = document.createElement("span");
        openIcon.className = "search-source-open";
        openIcon.textContent = "↗";
        openIcon.setAttribute("aria-hidden", "true");

        card.append(number, details, openIcon);
        list.appendChild(card);
    });

    container.append(heading, list);
    return container;
}

function createMessage(role, text, options = {}) {
    const wrapper = document.createElement("article");
    wrapper.className = `message ${role}`;

    if (options.typing) {
        wrapper.classList.add("typing");
    }

    const avatar = document.createElement("div");
    avatar.className = "message-avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = role === "user" ? "Y" : "V";

    const content = document.createElement("div");
    content.className = "message-content";

    const name = document.createElement("div");
    name.className = "message-name";
    name.textContent = role === "user" ? "You" : "VELORA";

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";

    if (options.typing) {
        bubble.setAttribute("aria-label", "VELORA is thinking");

        const label = document.createElement("span");
        label.textContent = "Thinking";

        const dots = document.createElement("span");
        dots.className = "typing-dots";
        dots.setAttribute("aria-hidden", "true");

        for (let i = 0; i < 3; i += 1) {
            dots.appendChild(document.createElement("span"));
        }

        bubble.append(label, document.createTextNode(" "), dots);
    } else if (role === "assistant") {
        const parsed = parseSearchReply(text);

        const answer = document.createElement("div");
        answer.className = "reply-text";
        answer.textContent = parsed.answer;
        bubble.appendChild(answer);

        if (parsed.sources.length > 0) {
            bubble.appendChild(createSourceCards(parsed.sources));
        }
    } else {
        bubble.textContent = text;
    }

    content.append(name, bubble);
    wrapper.append(avatar, content);
    elements.messages.appendChild(wrapper);
    scrollToLatest();

    return wrapper;
}

function showConversation() {
    const workspace = document.querySelector(".workspace");

    if (elements.orb && workspace) {
        workspace.appendChild(elements.orb);
        elements.orb.classList.add("orb-chat-background");
    }

    if (elements.welcome) {
        elements.welcome.hidden = true;
    }

    if (elements.messages) {
        elements.messages.style.display = "flex";
    }
}

function showWelcome() {
    if (elements.orb && elements.welcome) {
        elements.orb.classList.remove("orb-chat-background");

        const eyebrow = elements.welcome.querySelector(".welcome-eyebrow");

        if (eyebrow) {
            elements.welcome.insertBefore(elements.orb, eyebrow);
        } else {
            elements.welcome.prepend(elements.orb);
        }
    }

    if (elements.welcome) {
        elements.welcome.hidden = false;
    }

    if (elements.messages) {
        elements.messages.replaceChildren();
        elements.messages.style.display = "none";
    }
}

function createConversationId() {
    return `velora-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function cleanMessages(messages) {
    if (!Array.isArray(messages)) {
        return [];
    }

    return messages
        .filter(
            (item) =>
                item &&
                ["user", "assistant"].includes(item.role) &&
                typeof item.content === "string" &&
                item.content.trim().length > 0
        )
        .map((item) => ({
            role: item.role,
            content: item.content.slice(0, 4000),
        }))
        .slice(-MAX_STORED_MESSAGES);
}

function getConversationTitle(messages) {
    const firstUserMessage = messages.find((item) => item.role === "user");

    if (!firstUserMessage) {
        return "New conversation";
    }

    const title = firstUserMessage.content.replace(/\s+/g, " ").trim();

    return title.length > 42 ? `${title.slice(0, 42)}…` : title;
}

function renderRecentChats() {
    const list = document.getElementById("recent-chat-list");
    const emptyMessage = document.getElementById("recent-chat-empty");

    if (!list) {
        return;
    }

    list.replaceChildren();

    const sortedChats = [...savedConversations].sort(
        (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)
    );

    sortedChats.forEach((chat) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "recent-chat-item";
        button.textContent = chat.title || "New conversation";
        button.title = chat.title || "New conversation";
        button.dataset.chatId = chat.id;

        if (chat.id === activeConversationId) {
            button.classList.add("active");
            button.setAttribute("aria-current", "true");
        }

        button.addEventListener("click", () => {
            openSavedConversation(chat.id);
        });

        list.appendChild(button);
    });

    if (emptyMessage) {
        emptyMessage.hidden = sortedChats.length > 0;
    }
}

function saveConversation() {
    try {
        conversationHistory =
            conversationHistory.slice(-MAX_STORED_MESSAGES);

        if (conversationHistory.length === 0) {
            if (activeConversationId) {
                savedConversations = savedConversations.filter(
                    (chat) => chat.id !== activeConversationId
                );

                activeConversationId = null;
                localStorage.setItem(
                    CHATS_STORAGE_KEY,
                    JSON.stringify(savedConversations)
                );
                renderRecentChats();
            }

            return;
        }

        if (!activeConversationId) {
            activeConversationId = createConversationId();
        }

        const chat = {
            id: activeConversationId,
            title: getConversationTitle(conversationHistory),
            updatedAt: new Date().toISOString(),
            messages: [...conversationHistory],
        };

        savedConversations = [
            chat,
            ...savedConversations.filter(
                (item) => item.id !== activeConversationId
            ),
        ].slice(0, 30);

        localStorage.setItem(
            CHATS_STORAGE_KEY,
            JSON.stringify(savedConversations)
        );

        renderRecentChats();
    } catch (error) {
        console.warn("VELORA could not save conversation:", error);
        setVoiceStatus(
            "Conversation storage is unavailable. Chat can still work."
        );
    }
}

function openSavedConversation(id) {
    if (isSending) {
        return;
    }

    const chat = savedConversations.find((item) => item.id === id);

    if (!chat) {
        return;
    }

    if (recognition && isListening) {
        recognition.stop();
    }

    if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
    }

    activeConversationId = chat.id;
    conversationHistory = cleanMessages(chat.messages);

    showConversation();

    conversationHistory.forEach((item) => {
        createMessage(item.role, item.content);
    });

    renderRecentChats();
    setVoiceStatus("Conversation reopened.");

    if (elements.input) {
        elements.input.focus();
    }
}

function startNewConversation() {
    if (isSending) {
        return;
    }

    if (recognition && isListening) {
        recognition.stop();
    }

    if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
    }

    conversationHistory = [];
    activeConversationId = null;

    showWelcome();
    renderRecentChats();

    if (elements.input) {
        elements.input.value = "";
        elements.input.style.height = "auto";
        elements.input.focus();
    }

    setVoiceStatus("Voice input ready.");
}

function loadConversation() {
    try {
        const savedChats = localStorage.getItem(CHATS_STORAGE_KEY);

        if (savedChats) {
            const parsedChats = JSON.parse(savedChats);

            if (Array.isArray(parsedChats)) {
                savedConversations = parsedChats
                    .filter(
                        (chat) =>
                            chat &&
                            typeof chat.id === "string" &&
                            Array.isArray(chat.messages)
                    )
                    .map((chat) => {
                        const messages = cleanMessages(chat.messages);

                        return {
                            id: chat.id,
                            title:
                                typeof chat.title === "string"
                                    ? chat.title
                                    : getConversationTitle(messages),
                            updatedAt:
                                typeof chat.updatedAt === "string"
                                    ? chat.updatedAt
                                    : new Date().toISOString(),
                            messages,
                        };
                    })
                    .filter((chat) => chat.messages.length > 0)
                    .slice(0, 30);
            }
        }

        // Migrate the previous single-conversation format if necessary.
        if (savedConversations.length === 0) {
            const oldSaved = localStorage.getItem(STORAGE_KEY);

            if (oldSaved) {
                const oldMessages = cleanMessages(JSON.parse(oldSaved));

                if (oldMessages.length > 0) {
                    savedConversations = [{
                        id: createConversationId(),
                        title: getConversationTitle(oldMessages),
                        updatedAt: new Date().toISOString(),
                        messages: oldMessages,
                    }];

                    localStorage.setItem(
                        CHATS_STORAGE_KEY,
                        JSON.stringify(savedConversations)
                    );
                }
            }
        }

        // Start at the welcome screen; previous chats remain in the sidebar.
        activeConversationId = null;
        conversationHistory = [];
        showWelcome();
        renderRecentChats();
    } catch (error) {
        console.warn("VELORA could not load saved conversations:", error);
        savedConversations = [];
        activeConversationId = null;
        conversationHistory = [];
        showWelcome();
        renderRecentChats();
    }
}

function setSendingState(sending) {

    isSending = sending;
    updateOrbState();

    if (elements.sendButton) {
        elements.sendButton.disabled = sending;
        elements.sendButton.setAttribute("aria-busy", String(sending));

        const label = elements.sendButton.querySelector("span");
        if (label) {
            label.textContent = sending ? "Thinking..." : "Send message";
        }
    }

    if (elements.input) {
        elements.input.disabled = sending;
    }
}

let veloraPreferredSpeechVoice = null;

function selectVeloraSpeechVoice() {
    if (!("speechSynthesis" in window)) {
        return null;
    }

    const voices = window.speechSynthesis.getVoices();

    if (!voices.length) {
        return null;
    }

    // Preferred voice order: British, American, then Indian English.
    const preferredNames = [
        "Google UK English Female",
        "Microsoft Zira - English (United States)",
        "Microsoft Heera - English (India)"
    ];

    for (const name of preferredNames) {
        const voice = voices.find((item) => item.name === name);

        if (voice) {
            return voice;
        }
    }

    const englishVoices = voices.filter((voice) =>
        /^en(-|$)/i.test(voice.lang || "")
    );

    return englishVoices[0] || voices[0] || null;
}

if ("speechSynthesis" in window) {
    veloraPreferredSpeechVoice = selectVeloraSpeechVoice();

    window.speechSynthesis.addEventListener(
        "voiceschanged",
        () => {
            veloraPreferredSpeechVoice = selectVeloraSpeechVoice();
            console.info(
                "VELORA voice available:",
                veloraPreferredSpeechVoice?.name || "Browser default"
            );
        }
    );
}

function speakText(text) {
    if (!speakReplies || !("speechSynthesis" in window)) {
        return;
    }

    const speechEngine = window.speechSynthesis;

    speechEngine.cancel();

    // Keep search citations and source URLs out of spoken replies.
    const spokenText = parseSearchReply(text).answer;

    if (!spokenText || !spokenText.trim()) {
        return;
    }

    // Retry selection in case Chrome loaded voices after startup.
    veloraPreferredSpeechVoice =
        selectVeloraSpeechVoice() || veloraPreferredSpeechVoice;

    const utterance = new SpeechSynthesisUtterance(spokenText);

    utterance.voice = veloraPreferredSpeechVoice;
    utterance.lang =
        veloraPreferredSpeechVoice?.lang || "en-US";

    // Calm, clear, conversational delivery.
    utterance.rate = 0.93;
    utterance.pitch = 1.06;
    utterance.volume = 1;

    utterance.onerror = (event) => {
        if (event.error !== "canceled" && event.error !== "interrupted") {
            console.warn("VELORA speech playback:", event.error);
            setVoiceStatus(
                "Spoken reply failed. Text chat is still available."
            );
        }
    };

    utterance.onstart = () => {
        setVoiceStatus("VELORA is speaking...");
        updateOrbState();
    };

    utterance.onend = () => {
        if (!isListening) {
            setVoiceStatus("Voice features ready.");
        }

        updateOrbState();
    };

    speechEngine.speak(utterance);
}

async function sendMessage(rawMessage) {
    const message = rawMessage.trim();

    if (!message || isSending) {
        return;
    }

    if (message.length > 4000) {
        showConversation();
        createMessage(
            "assistant",
            "Please keep your message under 4,000 characters."
        );
        return;
    }

    showConversation();
    createMessage("user", message);

    if (elements.input) {
        elements.input.value = "";
        elements.input.style.height = "auto";
    }

    conversationHistory.push({ role: "user", content: message });
    saveConversation();
    setSendingState(true);

    const typingMessage = createMessage("assistant", "", { typing: true });

    try {
        const response = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                message,
                history: conversationHistory.slice(-20),
            }),
        });

        let data;

        try {
            data = await response.json();
        } catch {
            throw new Error("The server returned an unreadable response.");
        }

        if (!response.ok) {
            throw new Error(
                data.detail || `The server returned HTTP ${response.status}.`
            );
        }

        typingMessage.remove();

        const reply =
            typeof data.reply === "string" && data.reply.trim()
                ? data.reply.trim()
                : "I received an empty response. Please try again.";

        createMessage("assistant", reply);

        conversationHistory.push({
            role: "assistant",
            content: reply,
        });

        saveConversation();
        speakText(reply);
    } catch (error) {
        typingMessage.remove();

        const lastMessage = conversationHistory[conversationHistory.length - 1];

        if (
            lastMessage &&
            lastMessage.role === "user" &&
            lastMessage.content === message
        ) {
            conversationHistory.pop();
            saveConversation();
        }

        createMessage(
            "assistant",
            `I couldn't reach the local AI service. ${
                error.message ||
                "Please check that FastAPI and Ollama are running."
            }`
        );

        console.error("VELORA chat error:", error);
    } finally {
        setSendingState(false);

        if (elements.input) {
            elements.input.focus();
        }

        checkHealth();
    }
}


async function analyzeDocument(file, question) {
    if (!file || isSending) return;

    const allowedExtensions = /\.(pdf|txt|docx|csv|xlsx|xlsm)$/i;

    if (!allowedExtensions.test(file.name)) {
        createMessage(
            "assistant",
            "Unsupported file type. Select a PDF, TXT, DOCX, CSV, XLSX, or XLSM file."
        );
        return;
    }

    if (file.size > 10 * 1024 * 1024) {
        createMessage(
            "assistant",
            "The document exceeds the 10 MB limit. Please choose a smaller file."
        );
        return;
    }

    const prompt = question.trim() ||
        "Summarize this document and identify its key points.";

    const userMessage =
        `Analyze document: ${file.name}\nQuestion: ${prompt}`;

    showConversation();
    createMessage("user", userMessage);

    conversationHistory.push({
        role: "user",
        content: userMessage,
    });

    saveConversation();
    setSendingState(true);

    const typingMessage = createMessage("assistant", "", {
        typing: true,
    });

    try {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("question", prompt);

        const response = await fetch("/api/documents/analyze", {
            method: "POST",
            body: formData,
        });

        let data;

        try {
            data = await response.json();
        } catch {
            throw new Error("The server returned an unreadable response.");
        }

        if (!response.ok) {
            throw new Error(
                data.detail ||
                `The server returned HTTP ${response.status}.`
            );
        }

        if (
            typeof data.reply !== "string" ||
            !data.reply.trim()
        ) {
            throw new Error("VELORA received an empty document analysis.");
        }

        typingMessage.remove();

        const reply = data.reply.trim();

        createMessage("assistant", reply);

        conversationHistory.push({
            role: "assistant",
            content: reply,
        });

        saveConversation();
        speakText(reply);

        if (elements.documentInput) {
            elements.documentInput.value = "";
        }

        if (elements.documentButton) {
            const label = elements.documentButton.querySelector(
                "span:last-child"
            );

            if (label) {
                label.textContent = "Document";
            }

            elements.documentButton.title =
                "Upload a document for analysis";
        }

        if (elements.input) {
            elements.input.value = "";
            elements.input.style.height = "auto";
        }
    } catch (error) {
        typingMessage.remove();

        const lastMessage =
            conversationHistory[conversationHistory.length - 1];

        if (
            lastMessage &&
            lastMessage.role === "user" &&
            lastMessage.content === userMessage
        ) {
            conversationHistory.pop();
            saveConversation();
        }

        createMessage(
            "assistant",
            `I couldn't analyze that document. ${
                error.message ||
                "Please check that VELORA is running."
            }`
        );

        console.error(
            "VELORA document analysis error:",
            error
        );
    } finally {
        setSendingState(false);

        if (elements.input) {
            elements.input.focus();
        }

        checkHealth();
    }
}
function setListeningState(listening) {
    isListening = listening;
    updateOrbState();

    if (elements.micButton) {
        elements.micButton.classList.toggle("listening", listening);
        elements.micButton.classList.toggle("active", listening);
        elements.micButton.setAttribute("aria-pressed", String(listening));
        elements.micButton.title = listening
            ? "Stop voice input"
            : "Start voice input";
        elements.micButton.setAttribute(
            "aria-label",
            listening ? "Stop voice input" : "Start voice input"
        );
    }

    if (elements.micLabel) {
        elements.micLabel.textContent = listening ? "Listening..." : "Speak";
    }
}

function setupSpeechRecognition() {
    if (!SpeechRecognitionAPI) {
        if (elements.micButton) {
            elements.micButton.disabled = true;
            elements.micButton.title =
                "Speech recognition is not supported in this browser.";
        }

        setVoiceStatus(
            "Voice input is not supported here. Try an up-to-date version of Chrome or Edge."
        );
        return;
    }

    recognition = new SpeechRecognitionAPI();
    recognition.lang = "en-US";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    let finalTranscript = "";

    recognition.onstart = () => {
        finalTranscript = "";
        setListeningState(true);
        setVoiceStatus("Listening... Speak clearly into your microphone.");
    };

    recognition.onresult = (event) => {
        let interimTranscript = "";

        for (let i = event.resultIndex; i < event.results.length; i += 1) {
            const transcript = event.results[i][0].transcript;

            if (event.results[i].isFinal) {
                finalTranscript += transcript;
            } else {
                interimTranscript += transcript;
            }
        }

        const combined = `${finalTranscript} ${interimTranscript}`.trim();

        if (combined && elements.input) {
            elements.input.value = combined;
            elements.input.style.height = "auto";
            elements.input.style.height =
                `${Math.min(elements.input.scrollHeight, 180)}px`;
        }

        setVoiceStatus(
            finalTranscript.trim()
                ? "Transcript ready. Review it, then press Send."
                : "Recognizing your speech..."
        );
    };

    recognition.onerror = (event) => {
        const messages = {
            "not-allowed":
                "Microphone access was blocked. Allow microphone access in your browser settings.",
            "service-not-allowed":
                "The browser speech service is unavailable or blocked.",
            "no-speech":
                "No speech detected. Try again and speak after listening starts.",
            "audio-capture": "No working microphone was found.",
            network: "The speech recognition service reported a network error.",
            aborted: "Voice input was stopped.",
        };

        setVoiceStatus(
            messages[event.error] ||
            `Speech recognition error: ${event.error}. You can still type.`
        );
    };

    recognition.onend = () => {
        setListeningState(false);

        if (elements.input && elements.input.value.trim()) {
            setVoiceStatus("Transcript ready. Review it, then press Send.");
        } else {
            setVoiceStatus("Voice input ready.");
        }
    };
}

function toggleListening() {
    if (!recognition) {
        return;
    }

    if (isListening) {
        recognition.stop();
        return;
    }

    try {
        if (elements.input) {
            elements.input.value = "";
            elements.input.style.height = "auto";
        }

        recognition.start();
    } catch (error) {
        console.error("VELORA microphone error:", error);
        setVoiceStatus(
            "Could not start the microphone. Wait a moment and try again."
        );
    }
}

function updateSpeechToggle() {
    if (!elements.speechToggle) {
        return;
    }

    elements.speechToggle.classList.toggle("active", speakReplies);
    elements.speechToggle.setAttribute("aria-pressed", String(speakReplies));
    elements.speechToggle.title = speakReplies
        ? "Turn off spoken replies"
        : "Enable spoken replies";
    elements.speechToggle.setAttribute(
        "aria-label",
        speakReplies ? "Turn off spoken replies" : "Enable spoken replies"
    );

    if (elements.speechToggleLabel) {
        elements.speechToggleLabel.textContent = speakReplies
            ? "Voice replies on"
            : "Voice replies off";
    }
}

if (elements.documentButton && elements.documentInput) {
    elements.documentButton.addEventListener("click", () => {
        if (!isSending) {
            elements.documentInput.click();
        }
    });

    elements.documentInput.addEventListener("change", () => {
        const file = elements.documentInput.files?.[0];

        if (!file) return;

        const label = elements.documentButton.querySelector(
            "span:last-child"
        );

        if (label) {
            label.textContent =
                file.name.length > 22
                    ? `${file.name.slice(0, 19)}...`
                    : file.name;
        }

        elements.documentButton.title = file.name;

        setVoiceStatus(`Selected document: ${file.name}`);
    });
}

if (elements.form) {
    elements.form.addEventListener("submit", (event) => {
        event.preventDefault();

        const file = elements.documentInput?.files?.[0];

        if (file) {
            analyzeDocument(file, elements.input.value);
        } else {
            sendMessage(elements.input.value);
        }
    });
}

if (elements.input) {
    elements.input.addEventListener("keydown", (event) => {
        if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.isComposing
        ) {
            event.preventDefault();

            if (
                elements.form &&
                typeof elements.form.requestSubmit === "function"
            ) {
                elements.form.requestSubmit();
            } else {
                sendMessage(elements.input.value);
            }
        }
    });

    elements.input.addEventListener("input", () => {
        elements.input.style.height = "auto";
        elements.input.style.height =
            `${Math.min(elements.input.scrollHeight, 180)}px`;
    });
}

document.querySelectorAll(".suggestion[data-prompt]").forEach((button) => {
    button.addEventListener("click", () => {
        sendMessage(button.dataset.prompt || "");
    });
});

if (elements.newChatButton) {
    elements.newChatButton.addEventListener("click", startNewConversation);
}
if (elements.micButton) {
    elements.micButton.addEventListener("click", toggleListening);
}

if (elements.speechToggle) {
    elements.speechToggle.addEventListener("click", () => {
        speakReplies = !speakReplies;

        if (!speakReplies && "speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }

        updateSpeechToggle();

        setVoiceStatus(
            speakReplies
                ? "Spoken replies enabled."
                : "Spoken replies disabled."
        );
    });
}

document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
        checkHealth();
    }
});

loadConversation();
setupSpeechRecognition();
updateSpeechToggle();
checkHealth();

healthCheckTimer = window.setInterval(checkHealth, 15000);

window.addEventListener("pagehide", () => {
    if (healthCheckTimer !== null) {
        window.clearInterval(healthCheckTimer);
    }

    if (recognition && isListening) {
        recognition.abort();
    }

    if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
    }
});

/* VELORA_DOCUMENT_PICKER_CAPTURE_FIX */
document.addEventListener("click", function (event) {
    const target = event.target;
    const button = target && target.closest
        ? target.closest("#document-button")
        : null;

    if (!button) {
        return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();

    const input = document.getElementById("document-input");

    if (!input) {
        console.error("VELORA: document-input was not found.");
        return;
    }

    input.click();
}, true);
