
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
};

let isSending = false;
let healthCheckTimer = null;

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
        const online = data.status === "online" &&
            data.ollama_available === true;

        setConnectionStatus(
            online,
            online ? "Local AI connected" : "API online · AI unavailable"
        );

        if (elements.topStatus) {
            elements.topStatus.textContent = online
                ? `Connected · ${data.python_ai_model || "Local model"}`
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
        // textContent prevents model output from being interpreted as HTML.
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

function setSendingState(sending) {
    isSending = sending;

    if (elements.sendButton) {
        elements.sendButton.disabled = sending;
        elements.sendButton.setAttribute(
            "aria-busy",
            String(sending)
        );

        const label = elements.sendButton.querySelector("span:first-child");
        if (label) {
            label.textContent = sending ? "Thinking…" : "Send message";
        }
    }

    if (elements.input) {
        elements.input.disabled = sending;
    }
}

async function sendMessage(rawMessage) {
    const message = rawMessage.trim();

    if (!message || isSending) {
        return;
    }

    if (message.length > 4000) {
        createMessage("assistant", "Please keep your message under 4,000 characters.");
        return;
    }

    showConversation();
    createMessage("user", message);

    elements.input.value = "";
    elements.input.style.height = "auto";

    setSendingState(true);
    const typingMessage = createMessage("assistant", "", { typing: true });

    try {
        const response = await fetch("/api/chat", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ message }),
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

        const reply = typeof data.reply === "string" && data.reply.trim()
            ? data.reply.trim()
            : "I received an empty response. Please try again.";

        createMessage("assistant", reply);
    } catch (error) {
        typingMessage.remove();

        createMessage(
            "assistant",
            `I couldn't reach the local AI service. ${error.message || "Please check that FastAPI and Ollama are running, then try again."}`
        );

        console.error("VELORA chat error:", error);
    } finally {
        setSendingState(false);
        elements.input.focus();
        checkHealth();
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
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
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
        elements.input.style.height = `${Math.min(
            elements.input.scrollHeight,
            180
        )}px`;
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

        showWelcome();

        if (elements.input) {
            elements.input.value = "";
            elements.input.focus();
        }
    });
}

document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
        checkHealth();
    }
});

checkHealth();
healthCheckTimer = window.setInterval(checkHealth, 15000);

window.addEventListener("pagehide", () => {
    if (healthCheckTimer !== null) {
        window.clearInterval(healthCheckTimer);
    }
});
