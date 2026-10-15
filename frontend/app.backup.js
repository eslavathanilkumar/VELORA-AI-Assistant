"use strict";

const elements = {
    welcome: document.getElementById("welcome"),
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
};

const STORAGE_KEY = "velora_conversation_v1";
const MAX_STORED_MESSAGES = 40;

let conversationHistory = [];
let isSending = false;
let healthCheckTimer = null;
let recognition = null;
let isListening = false;
let speakReplies = false;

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
    if (elements.welcome) {
        elements.welcome.hidden = true;
    }

    if (elements.messages) {
        elements.messages.style.display = "flex";
    }
}

function showWelcome() {
    if (elements.welcome) {
        elements.welcome.hidden = false;
    }

    if (elements.messages) {
        elements.messages.replaceChildren();
        elements.messages.style.display = "none";
    }
}

function saveConversation() {
    try {
        conversationHistory =
            conversationHistory.slice(-MAX_STORED_MESSAGES);

        localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify(conversationHistory)
        );
    } catch (error) {
        console.warn("VELORA could not save conversation:", error);
        setVoiceStatus(
            "Conversation storage is unavailable. Chat can still work."
        );
    }
}

function loadConversation() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY);

        if (!saved) {
            return;
        }

        const parsed = JSON.parse(saved);

        if (!Array.isArray(parsed)) {
            return;
        }

        conversationHistory = parsed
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

        if (conversationHistory.length > 0) {
            showConversation();

            conversationHistory.forEach((item) => {
                createMessage(
                    item.role === "user" ? "user" : "assistant",
                    item.content
                );
            });
        }
    } catch (error) {
        console.warn("VELORA could not restore conversation:", error);
        conversationHistory = [];
    }
}

function setSendingState(sending) {
    isSending = sending;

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

function speakText(text) {
    if (!speakReplies || !("speechSynthesis" in window)) {
        return;
    }

    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.rate = 1;
    utterance.pitch = 1;
    utterance.volume = 1;

    utterance.onerror = (event) => {
        console.warn("VELORA speech playback:", event.error);
        setVoiceStatus("Spoken reply failed. Text chat is still available.");
    };

    utterance.onstart = () => {
        setVoiceStatus("VELORA is speaking...");
    };

    utterance.onend = () => {
        if (!isListening) {
            setVoiceStatus("Voice features ready.");
        }
    };

    window.speechSynthesis.speak(utterance);
}

async function sendMessage(rawMessage) {
    const message = rawMessage.trim();

    if (!message || isSending) {
        return;
    }

    if (message.length > 4000) {
        showConversation();
        createMessage("assistant", "Please keep your message under 4,000 characters.");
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

        // Do not retain an unanswered message as conversation memory.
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

function setListeningState(listening) {
    isListening = listening;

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

if (elements.form) {
    elements.form.addEventListener("submit", (event) => {
        event.preventDefault();
        sendMessage(elements.input.value);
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

            if (elements.form && typeof elements.form.requestSubmit === "function") {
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
    elements.newChatButton.addEventListener("click", () => {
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

        try {
            localStorage.removeItem(STORAGE_KEY);
        } catch (error) {
            console.warn("VELORA could not clear saved conversation:", error);
        }

        showWelcome();

        if (elements.input) {
            elements.input.value = "";
            elements.input.style.height = "auto";
            elements.input.focus();
        }

        setVoiceStatus("Voice input ready.");
    });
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
