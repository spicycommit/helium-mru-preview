const DEBUG = false;

let mru = [];
let session = null;
let thumbnails = new Map();
let captureTimer = null;
let nextSessionId = 1;
const PANEL_URL = chrome.runtime.getURL("src/panel.html");
const SESSION_TIMEOUT_MS = 30000;
let panelCssPromise = null;

function getPanelCss() {
    if (!panelCssPromise) {
        panelCssPromise = fetch(chrome.runtime.getURL("src/panel.css"))
            .then((response) => {
                if (!response.ok) throw new Error("panel.css load failed");
                return response.text();
            })
            .catch((error) => {
                panelCssPromise = null;
                throw error;
            });
    }
    return panelCssPromise;
}

getPanelCss().catch(() => { });

function columnsForCount(count) {
    const rows = Math.max(1, Math.ceil(count / 5));
    return Math.max(1, Math.ceil(count / rows));
}

function isPanelUrl(url = "") {
    return url.startsWith(PANEL_URL);
}

async function seed() {
    const tabs = await chrome.tabs.query({});
    mru = tabs
        .filter((tab) => tab.id !== undefined && !isPanelUrl(tab.url || tab.pendingUrl || ""))
        .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))
        .map((tab) => tab.id);
    await updateTooltip();

    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id) scheduleCapture(activeTab.id, activeTab.windowId, 300);
}

const ready = seed().catch((error) => {
    if (DEBUG) console.error("Seed failed:", error);
});

function moveToFront(tabId) {
    mru = [tabId, ...mru.filter((id) => id !== tabId)];
}

function scheduleCapture(tabId, windowId, delay = 800) {
    clearTimeout(captureTimer);
    captureTimer = setTimeout(() => {
        captureThumbnail(tabId, windowId);
    }, delay);
}

async function captureThumbnail(tabId, windowId) {
    if (session) return;

    try {
        const tab = await chrome.tabs.get(tabId);
        if (!tab.active || isPanelUrl(tab.url || "") || isRestrictedUrl(tab.url || "")) return;

        const dataUrl = await chrome.tabs.captureVisibleTab(windowId ?? tab.windowId, {
            format: "jpeg",
            quality: 55,
        });

        const thumbnail = await shrinkThumbnail(dataUrl);
        thumbnails.set(tabId, thumbnail);
        if (DEBUG) {
            console.log("Thumbnail captured:", tab.title, Math.round(thumbnail.length / 1024) + "KB");
        }
    } catch { }
}

async function shrinkThumbnail(dataUrl) {
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);

    const width = 320;
    const height = 180;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");

    const targetRatio = width / height;
    const sourceRatio = bitmap.width / bitmap.height;

    let sourceWidth = bitmap.width;
    let sourceHeight = bitmap.height;
    let sourceX = 0;
    let sourceY = 0;

    if (sourceRatio > targetRatio) {
        sourceWidth = Math.round(bitmap.height * targetRatio);
        sourceX = Math.round((bitmap.width - sourceWidth) / 2);
    } else {
        sourceHeight = Math.round(bitmap.width / targetRatio);
        sourceY = 0;
    }

    context.drawImage(
        bitmap,
        sourceX,
        sourceY,
        sourceWidth,
        sourceHeight,
        0,
        0,
        width,
        height
    );
    bitmap.close();

    const smallBlob = await canvas.convertToBlob({
        type: "image/jpeg",
        quality: 0.65,
    });

    return blobToDataUrl(smallBlob);
}

async function blobToDataUrl(blob) {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunkSize = 0x8000;

    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }

    return `data:image/jpeg;base64,${btoa(binary)}`;
}

async function updateTooltip() {
    if (!DEBUG) return;

    const tabs = await chrome.tabs.query({});
    const byId = new Map(tabs.map((tab) => [tab.id, tab]));
    const lines = mru
        .filter((id) => byId.has(id) && !isPanelUrl(byId.get(id).url || ""))
        .map((id, index) => `${index + 1}. ${(byId.get(id).title || "Untitled").slice(0, 60)}`);
    await chrome.action.setTitle({ title: lines.join("\n") || "Helium MRU Preview" });
    console.log("MRU order:\n" + lines.join("\n"));
}

function resetSessionWatchdog(currentSession) {
    clearTimeout(currentSession.watchdogTimer);
    currentSession.watchdogTimer = setTimeout(() => {
        expireSession(currentSession.id);
    }, SESSION_TIMEOUT_MS);
}

async function expireSession(sessionId) {
    if (!session || session.id !== sessionId) return;

    const current = session;
    session = null;
    clearTimeout(current.watchdogTimer);

    if (current.injected) {
        await removeInjectedPanel(current.tabId, current.id);
    }

    if (current.panelWindowId) {
        try {
            await chrome.windows.remove(current.panelWindowId);
        } catch { }
    }
}

chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
    await ready;
    if (tabId === session?.panelTabId) return;

    let tab = null;
    try {
        tab = await chrome.tabs.get(tabId);
    } catch {
        return;
    }
    if (isPanelUrl(tab.url || tab.pendingUrl || "")) return;

    if (session?.closingTabId != null) {
        if (session.closingOrigin && tabId === session.tabId) {
            moveToFront(tabId);
        }
        return;
    }

    if (
        session &&
        session.state !== "committing" &&
        session.state !== "cancelling" &&
        tabId !== session.tabId &&
        tabId !== session.panelTabId
    ) {
        await expireSession(session.id);
    } else if (session?.surface === "window" && tabId === session.tabId) {
        await expireSession(session.id);
    }

    moveToFront(tabId);
    await updateTooltip();
    scheduleCapture(tabId, windowId);
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
    await ready;
    mru = mru.filter((id) => id !== tabId);
    thumbnails.delete(tabId);

    if (session) {
        const removedIndex = session.items.findIndex((item) => item.id === tabId);
        if (removedIndex !== -1) {
            session.items.splice(removedIndex, 1);

            if (!session.items.length) {
                await expireSession(session.id);
            } else {
                if (removedIndex < session.index) session.index -= 1;
                if (session.index >= session.items.length) {
                    session.index = session.items.length - 1;
                }
                session.injected = false;
                session.forcePanelItems = true;
                resetSessionWatchdog(session);
                await renderSession(session);
            }
        }
    }

    await updateTooltip();
});

chrome.tabs.onCreated.addListener(async (tab) => {
    await ready;
    if (isPanelUrl(tab.url || tab.pendingUrl || "")) return;
    if (tab.id !== undefined && !mru.includes(tab.id)) mru.push(tab.id);

    if (
        session &&
        tab.id !== undefined &&
        tab.windowId === session.windowId &&
        !session.items.some((item) => item.id === tab.id)
    ) {
        session.items.push({
            id: tab.id,
            title: tab.title || "Untitled",
            url: tab.url || tab.pendingUrl || "",
            favIconUrl: tab.favIconUrl || "",
            thumbnail: "",
        });
        session.injected = false;
        session.forcePanelItems = true;
        resetSessionWatchdog(session);
        await renderSession(session);
    }

    await updateTooltip();
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    await ready;
    if (changeInfo.status === "complete" && tab.active) {
        scheduleCapture(tabId, tab.windowId);
    }
});

async function finishSession(commit, selectedIndex, messageSessionId) {
    if (!session) return;
    if (messageSessionId && session.id !== messageSessionId) return;
    if (session.state === "committing" || session.state === "cancelling") return;

    const current = session;
    current.state = commit ? "committing" : "cancelling";
    session = null;
    clearTimeout(current.watchdogTimer);

    if (
        Number.isInteger(selectedIndex) &&
        selectedIndex >= 0 &&
        selectedIndex < current.items.length
    ) {
        current.index = selectedIndex;
    }

    const targetId = commit ? current.items[current.index]?.id : current.tabId;

    try {
        if (current.windowId !== undefined) {
            await chrome.windows.update(current.windowId, { focused: true });
        }
        if (targetId !== undefined) {
            await chrome.tabs.update(targetId, { active: true });
        }
    } catch { }

    if (current.injected) {
        await removeInjectedPanel(current.tabId, current.id);
    }

    if (current.panelWindowId) {
        try {
            await chrome.windows.remove(current.panelWindowId);
        } catch { }
    }

    if (targetId !== undefined) {
        scheduleCapture(targetId, current.windowId, 900);
    }
}

async function closeTabFromPanel(tabId, messageSessionId) {
    if (!session || session.id !== messageSessionId) return;
    if (session.state === "committing" || session.state === "cancelling") return;

    const current = session;
    const removedIndex = current.items.findIndex((item) => item.id === tabId);
    if (removedIndex === -1) return;

    const wasOrigin = tabId === current.tabId;

    current.items.splice(removedIndex, 1);
    mru = mru.filter((id) => id !== tabId);
    thumbnails.delete(tabId);

    if (!current.items.length) {
        await expireSession(current.id);
        try {
            await chrome.tabs.remove(tabId);
        } catch { }
        return;
    }

    if (removedIndex < current.index) current.index -= 1;
    if (current.index >= current.items.length) {
        current.index = current.items.length - 1;
    }

    current.closingTabId = tabId;
    current.closingOrigin = wasOrigin;
    resetSessionWatchdog(current);

    let fallback = null;
    if (wasOrigin) {
        fallback = current.items[current.index] || current.items[0];
        current.tabId = fallback.id;

        if (current.surface !== "window") {
            current.injected = false;
            current.surface = isRestrictedUrl(fallback.url || "") ? "window" : "injected";
        }
    }

    try {
        await chrome.tabs.remove(tabId);
    } catch { }

    if (session?.id !== current.id) return;

    if (wasOrigin && fallback) {
        try {
            await chrome.tabs.update(fallback.id, { active: true });
        } catch { }

        if (current.surface === "window" && current.panelWindowId) {
            try {
                await chrome.windows.update(current.panelWindowId, { focused: true });
            } catch { }
        }
    }

    if (session?.id !== current.id) return;

    current.closingTabId = null;
    current.closingOrigin = false;

    if (current.surface === "window") {
        current.forcePanelItems = false;
    }

    await renderSession(current);
    await updateTooltip();
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "panel-ready") {
        if (session?.surface === "window") {
            session.panelReady = true;
            session.state = "open";
            if (sender.tab?.id !== undefined) session.panelTabId = sender.tab.id;
            sendResponse({ items: session.items, index: session.index, sessionId: session.id });
        } else {
            sendResponse(null);
        }
        return;
    }

    if (message?.type === "panel-select") {
        if (
            session &&
            session.id === message.sessionId &&
            session.state !== "committing" &&
            session.state !== "cancelling" &&
            Number.isInteger(message.index) &&
            message.index >= 0 &&
            message.index < session.items.length
        ) {
            session.index = message.index;
            session.lastCommandAt = Date.now();
            resetSessionWatchdog(session);
        }
    }

    if (message?.type === "panel-commit") {
        finishSession(true, message.index, message.sessionId);
    }

    if (message?.type === "panel-cancel") {
        finishSession(false, undefined, message.sessionId);
    }

    if (message?.type === "panel-close-tab") {
        closeTabFromPanel(message.tabId, message.sessionId);
    }

    if (message?.type === "panel-expire") {
        expireSession(message.sessionId);
    }
});

function injectPanel(items, selectedIndex, sessionId, css) {
    const fullscreenElement = document.fullscreenElement;
    if (
        fullscreenElement &&
        ["VIDEO", "CANVAS", "IFRAME", "IMG", "EMBED", "OBJECT"].includes(fullscreenElement.tagName)
    ) {
        return false;
    }

    document.getElementById("helium-mru-panel")?.remove();

    const host = document.createElement("div");
    host.id = "helium-mru-panel";
    host.dataset.sessionId = String(sessionId);
    host.dataset.selectedIndex = String(selectedIndex);
    host.style.cssText =
        "all:initial;position:fixed;inset:0;display:flex;align-items:center;justify-content:center;z-index:2147483647;pointer-events:auto;background:rgba(0,0,0,0.16);";

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
    <style>${css}</style>
    <div class="panel">
      <div class="wrap"></div>
      <div class="hint">Release Ctrl to switch &nbsp;·&nbsp; Middle-click or × to close &nbsp;·&nbsp; Esc to cancel</div>
    </div>
  `;

    const wrap = shadow.querySelector(".wrap");
    const columnsFor = (count) => {
        const rows = Math.max(1, Math.ceil(count / 5));
        return Math.max(1, Math.ceil(count / rows));
    };
    shadow.querySelector(".panel").style.setProperty("--cols", columnsFor(items.length));

    let localItems = items.slice();
    let localIndex = selectedIndex;

    host.__heliumMruSetIndex = (newIndex) => {
        localIndex = newIndex;
        host.dataset.selectedIndex = String(newIndex);
    };

    const cleanup = () => {
        document.removeEventListener("keyup", onKeyUp, true);
        document.removeEventListener("keydown", onKeyDown, true);
        if (host.__heliumMruTimer) clearTimeout(host.__heliumMruTimer);
    };

    const closePanel = (commit, selectedIndex, expired = false) => {
        cleanup();
        host.remove();
        try {
            chrome.runtime.sendMessage({
                type: expired ? "panel-expire" : commit ? "panel-commit" : "panel-cancel",
                index: selectedIndex,
                sessionId,
            });
        } catch { }
    };

    const resetLocalTimer = () => {
        if (host.__heliumMruTimer) clearTimeout(host.__heliumMruTimer);
        host.__heliumMruTimer = setTimeout(() => closePanel(false, undefined, true), 30000);
    };

    host.addEventListener("click", (event) => {
        if (event.composedPath?.()[0] === host) closePanel(false);
    });

    const selectLocal = (newIndex) => {
        if (!localItems.length) return;

        localIndex = (newIndex + localItems.length) % localItems.length;
        host.dataset.selectedIndex = String(localIndex);

        const cards = wrap.querySelectorAll(".card:not(.closing)");
        cards.forEach((card, index) => {
            card.classList.toggle("selected", index === localIndex);
        });

        const selectedCard = cards[localIndex];
        if (selectedCard) {
            wrap.scrollTop =
                selectedCard.offsetTop - wrap.clientHeight / 2 + selectedCard.clientHeight / 2;
        }

        resetLocalTimer();

        try {
            chrome.runtime.sendMessage({
                type: "panel-select",
                index: localIndex,
                sessionId,
            });
        } catch { }
    };

    const animateRemainingCards = (beforeRects) => {
        [...wrap.querySelectorAll(".card:not(.closing)")].forEach((remainingCard) => {
            const before = beforeRects.get(remainingCard);
            if (!before) return;

            const after = remainingCard.getBoundingClientRect();
            const dx = before.left - after.left;
            const dy = before.top - after.top;
            if (!dx && !dy) return;

            remainingCard.style.transition = "none";
            remainingCard.style.transform = `translate(${dx}px, ${dy}px)`;
            void remainingCard.offsetWidth;
            remainingCard.style.transition = "";
            remainingCard.style.transform = "";
        });
    };

    const closeCard = (card) => {
        if (card.dataset.closing) return;

        const cardIndex = Number(card.dataset.index);
        const item = localItems[cardIndex];
        if (!item) return;

        card.dataset.closing = "1";
        localItems.splice(cardIndex, 1);

        if (!localItems.length) {
            cleanup();
            host.remove();
            try {
                chrome.runtime.sendMessage({
                    type: "panel-close-tab",
                    tabId: item.id,
                    sessionId,
                });
            } catch { }
            return;
        }

        if (cardIndex < localIndex) localIndex -= 1;
        if (localIndex >= localItems.length) localIndex = localItems.length - 1;
        host.dataset.selectedIndex = String(localIndex);

        try {
            chrome.runtime.sendMessage({
                type: "panel-close-tab",
                tabId: item.id,
                sessionId,
            });
        } catch { }

        resetLocalTimer();
        card.classList.remove("selected");
        card.classList.add("closing");

        [...wrap.querySelectorAll(".card:not(.closing)")].forEach((remainingCard, remainingIndex) => {
            remainingCard.dataset.index = String(remainingIndex);
            remainingCard.classList.toggle("selected", remainingIndex === localIndex);
        });

        setTimeout(() => {
            if (!card.isConnected) return;

            const beforeRects = new Map(
                [...wrap.querySelectorAll(".card:not(.closing)")].map((remainingCard) => [
                    remainingCard,
                    remainingCard.getBoundingClientRect(),
                ])
            );

            card.remove();
            shadow.querySelector(".panel").style.setProperty("--cols", columnsFor(localItems.length));
            animateRemainingCards(beforeRects);
        }, 150);
    };

    const onKeyUp = (event) => {
        if (event.key === "Control") closePanel(true);
    };

    const onKeyDown = (event) => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            closePanel(false);
        }
        if (event.key === "ArrowRight" || event.key === "ArrowDown") {
            event.preventDefault();
            event.stopPropagation();
            selectLocal(localIndex + 1);
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            selectLocal(localIndex - 1);
        }
        if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            closePanel(true, localIndex);
        }
    };

    const makeIcon = (item) => {
        const letter = document.createElement("span");
        letter.className = "icon";
        letter.textContent = (item.title || "?").slice(0, 1).toUpperCase();
        if (!item.favIconUrl) return letter;

        const img = document.createElement("img");
        img.className = "icon";
        img.alt = "";
        img.onerror = () => img.replaceWith(letter);
        img.src = item.favIconUrl;
        return img;
    };

    localItems.forEach((item, index) => {
        const card = document.createElement("div");
        card.className = index === localIndex ? "card selected" : "card";
        card.dataset.index = String(index);
        card.dataset.tabId = String(item.id);
        card.style.setProperty("--delay", `${Math.min(index, 10) * 18}ms`);

        const preview = document.createElement("div");
        preview.className = "preview";
        if (item.thumbnail) {
            const shot = document.createElement("img");
            shot.className = "shot";
            shot.src = item.thumbnail;
            shot.alt = "";
            preview.appendChild(shot);
        } else {
            preview.appendChild(makeIcon(item));
        }

        const closeButton = document.createElement("button");
        closeButton.type = "button";
        closeButton.className = "close";
        closeButton.textContent = "×";
        closeButton.title = "Close tab";
        closeButton.setAttribute("aria-label", "Close tab");

        const title = document.createElement("div");
        title.className = "title";
        title.textContent = item.title;

        const row = document.createElement("div");
        row.className = "row";
        row.append(makeIcon(item), title);

        const domain = document.createElement("div");
        domain.className = "domain";
        try {
            const parsedUrl = new URL(item.url);
            domain.textContent = /^https?:$/i.test(parsedUrl.protocol)
                ? parsedUrl.hostname.replace(/^www\./, "")
                : parsedUrl.protocol === "file:"
                    ? "Local file"
                    : "Helium page";
        } catch {
            domain.textContent = "\u00a0";
        }

        card.title = item.title;
        card.append(preview, closeButton, row, domain);

        closeButton.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            closeCard(card);
        });

        card.addEventListener("mousedown", (event) => {
            if (event.button === 1) {
                event.preventDefault();
                event.stopPropagation();
                closeCard(card);
            }
        });

        card.addEventListener("auxclick", (event) => {
            if (event.button === 1) {
                event.preventDefault();
                event.stopPropagation();
            }
        });

        card.addEventListener("click", () => closePanel(true, Number(card.dataset.index)));
        wrap.appendChild(card);
    });

    (fullscreenElement || document.documentElement).appendChild(host);

    const selectedCard = shadow.querySelector(".card.selected");
    if (selectedCard) {
        wrap.scrollTop =
            selectedCard.offsetTop - wrap.clientHeight / 2 + selectedCard.clientHeight / 2;
    }

    host.__heliumMruClose = closePanel;
    host.__heliumMruCleanup = cleanup;
    resetLocalTimer();

    document.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("keydown", onKeyDown, true);

    return true;
}

function updatePanelSelection(sessionId, selectedIndex) {
    const host = document.getElementById("helium-mru-panel");
    if (!host || host.dataset.sessionId !== String(sessionId)) return false;

    const cards = host.shadowRoot?.querySelectorAll(".card:not(.closing)");
    if (!cards?.length) return false;

    host.dataset.selectedIndex = String(selectedIndex);
    if (host.__heliumMruSetIndex) host.__heliumMruSetIndex(selectedIndex);

    cards.forEach((card, index) => {
        card.classList.toggle("selected", index === selectedIndex);
    });

    const wrap = host.shadowRoot.querySelector(".wrap");
    const selectedCard = cards[selectedIndex];
    if (wrap && selectedCard) {
        wrap.scrollTop =
            selectedCard.offsetTop - wrap.clientHeight / 2 + selectedCard.clientHeight / 2;
    }

    if (host.__heliumMruTimer) clearTimeout(host.__heliumMruTimer);
    if (host.__heliumMruClose) {
        host.__heliumMruTimer = setTimeout(
            () => host.__heliumMruClose(false, undefined, true),
            30000
        );
    }

    return true;
}

function removePanelFromPage(sessionId) {
    const host = document.getElementById("helium-mru-panel");
    if (!host) return false;
    if (sessionId && host.dataset.sessionId !== String(sessionId)) return false;

    if (host.__heliumMruCleanup) host.__heliumMruCleanup();
    host.remove();
    return true;
}

async function removeInjectedPanel(tabId, sessionId) {
    try {
        await chrome.scripting.executeScript({
            target: { tabId },
            func: removePanelFromPage,
            args: [sessionId],
        });
    } catch { }
}

function isRestrictedUrl(url = "") {
    return (
        !/^https?:\/\//i.test(url) ||
        url.startsWith("https://chromewebstore.google.com/") ||
        url.startsWith("https://chrome.google.com/webstore/")
    );
}

async function renderSession(currentSession) {
    if (!currentSession || session?.id !== currentSession.id) return;

    if (currentSession.rendering) {
        currentSession.renderQueued = true;
        return;
    }

    currentSession.rendering = true;
    try {
        do {
            currentSession.renderQueued = false;
            const indexToRender = currentSession.index;

            if (currentSession.surface === "window") {
                if (currentSession.panelWindowId) {
                    await updatePanelWindow(currentSession);
                } else {
                    await openPanelWindow(currentSession);
                }
            } else {
                await renderInjectedPanel(currentSession, indexToRender);
            }
        } while (currentSession.renderQueued && session?.id === currentSession.id);
    } finally {
        currentSession.rendering = false;
    }
}

async function renderInjectedPanel(currentSession, indexToRender) {
    if (currentSession.injected) {
        try {
            const [result] = await chrome.scripting.executeScript({
                target: { tabId: currentSession.tabId },
                func: updatePanelSelection,
                args: [currentSession.id, indexToRender],
            });

            if (result?.result) {
                if (session?.id === currentSession.id) currentSession.state = "open";
                return;
            }
        } catch { }

        currentSession.injected = false;
    }

    try {
        const [result] = await chrome.scripting.executeScript({
            target: { tabId: currentSession.tabId },
            func: injectPanel,
            args: [currentSession.items, indexToRender, currentSession.id, await getPanelCss()],
        });

        if (session?.id !== currentSession.id) {
            await removeInjectedPanel(currentSession.tabId, currentSession.id);
            return;
        }

        if (result?.result === false) {
            currentSession.injected = false;
            currentSession.surface = "window";
            await openPanelWindow(currentSession);
            return;
        }

        currentSession.injected = true;
        currentSession.surface = "injected";
        currentSession.state = "open";
    } catch {
        if (session?.id !== currentSession.id) return;
        currentSession.injected = false;
        currentSession.surface = "window";
        await openPanelWindow(currentSession);
    }
}

async function updatePanelWindow(currentSession) {
    if (session?.id !== currentSession.id) return;

    if (!currentSession.panelWindowId) {
        await openPanelWindow(currentSession);
        return;
    }

    if (!currentSession.panelReady) return;

    try {
        const panelWindow = await chrome.windows.get(currentSession.panelWindowId);
        if (!panelWindow.focused) {
            await chrome.windows.update(currentSession.panelWindowId, { focused: true });
        }
    } catch {
        currentSession.panelWindowId = null;
        currentSession.panelTabId = null;
        currentSession.panelReady = false;
        await openPanelWindow(currentSession);
        return;
    }

    try {
        if (currentSession.forcePanelItems) {
            await chrome.tabs.sendMessage(currentSession.panelTabId, {
                type: "panel-update",
                sessionId: currentSession.id,
                items: currentSession.items,
                index: currentSession.index,
            });
            currentSession.forcePanelItems = false;
        } else {
            await chrome.tabs.sendMessage(currentSession.panelTabId, {
                type: "panel-index",
                sessionId: currentSession.id,
                index: currentSession.index,
            });
        }

        if (session?.id === currentSession.id) currentSession.state = "open";
    } catch {
        if (session?.id !== currentSession.id) return;

        const oldWindowId = currentSession.panelWindowId;
        currentSession.panelWindowId = null;
        currentSession.panelTabId = null;
        currentSession.panelReady = false;

        if (oldWindowId) {
            try {
                await chrome.windows.remove(oldWindowId);
            } catch { }
        }

        await openPanelWindow(currentSession);
    }
}

async function openPanelWindow(currentSession) {
    if (session?.id !== currentSession.id) return;

    currentSession.surface = "window";

    if (currentSession.panelWindowId) {
        await updatePanelWindow(currentSession);
        return;
    }

    const columns = columnsForCount(currentSession.items.length);
    const rows = Math.ceil(currentSession.items.length / columns);
    const width = Math.max(420, columns * 206 + 38);
    const height = Math.min(680, Math.max(280, rows * 180 + 110));
    let left;
    let top;

    try {
        const originWindow = await chrome.windows.get(currentSession.windowId);
        left = Math.round((originWindow.left || 0) + ((originWindow.width || width) - width) / 2);
        top = Math.round((originWindow.top || 0) + ((originWindow.height || height) - height) / 2);
    } catch { }

    let panelWindow;
    try {
        panelWindow = await chrome.windows.create({
            url: PANEL_URL,
            type: "popup",
            focused: true,
            width,
            height,
            left,
            top,
        });
    } catch {
        if (session?.id === currentSession.id) await expireSession(currentSession.id);
        return;
    }

    if (session?.id !== currentSession.id) {
        try {
            await chrome.windows.remove(panelWindow.id);
        } catch { }
        return;
    }

    currentSession.panelWindowId = panelWindow.id;
    currentSession.panelTabId = panelWindow.tabs?.[0]?.id || currentSession.panelTabId;
    currentSession.state = "opening";
}

chrome.windows.onRemoved.addListener((windowId) => {
    if (session?.panelWindowId !== windowId) return;

    const originWindowId = session.windowId;
    clearTimeout(session.watchdogTimer);
    session = null;

    if (originWindowId !== undefined) {
        chrome.windows.update(originWindowId, { focused: true }).catch(() => { });
    }
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
    if (!session) return;
    if (windowId === session.windowId || windowId === session.panelWindowId) return;
    if (session.surface === "window" && session.state === "opening") return;

    await expireSession(session.id);
});

async function handleCommand(command) {
    const step = command === "cycle-next" ? 1 : command === "cycle-prev" ? -1 : 0;
    if (!step) return;

    await ready;
    if (DEBUG) chrome.action.setBadgeText({ text: step === 1 ? "NEXT" : "PREV" });

    if (session) {
        if (session.state === "committing" || session.state === "cancelling") return;

        if (Date.now() - session.lastCommandAt > 10000) {
            const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            const activeIsOrigin = activeTab?.id === session.tabId;
            const activeIsPanel =
                activeTab?.id === session.panelTabId || isPanelUrl(activeTab?.url || "");

            if (!activeIsOrigin && !activeIsPanel) {
                await expireSession(session.id);
            }
        }
    }

    if (session) {
        const length = session.items.length;
        if (!length) {
            await expireSession(session.id);
            return;
        }

        session.index = (session.index + step + length) % length;
        session.lastCommandAt = Date.now();
        resetSessionWatchdog(session);
        await renderSession(session);
        return;
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || isPanelUrl(tab.url || "")) return;

    moveToFront(tab.id);
    const windowTabs = await chrome.tabs.query({ currentWindow: true });
    const byId = new Map(windowTabs.map((item) => [item.id, item]));
    const mruSet = new Set(mru);
    const orderedIds = [
        ...mru.filter((id) => byId.has(id)),
        ...windowTabs.map((item) => item.id).filter((id) => !mruSet.has(id)),
    ];
    const items = orderedIds
        .map((id) => byId.get(id))
        .filter(Boolean)
        .filter((item) => !isPanelUrl(item.url || ""))
        .map((item) => ({
            id: item.id,
            title: item.title || "Untitled",
            url: item.url || "",
            favIconUrl: item.favIconUrl || "",
            thumbnail: thumbnails.get(item.id) || "",
        }));

    if (!items.length) return;

    session = {
        id: `${Date.now()}-${nextSessionId++}`,
        state: "opening",
        tabId: tab.id,
        windowId: tab.windowId,
        items,
        index: step === 1 ? Math.min(1, items.length - 1) : items.length - 1,
        surface: isRestrictedUrl(tab.url) ? "window" : null,
        injected: false,
        rendering: false,
        renderQueued: false,
        forcePanelItems: false,
        panelWindowId: null,
        panelTabId: null,
        panelReady: false,
        closingTabId: null,
        closingOrigin: false,
        lastCommandAt: Date.now(),
        watchdogTimer: null,
    };

    resetSessionWatchdog(session);
    await renderSession(session);
}

chrome.commands.onCommand.addListener((command) => {
    handleCommand(command).catch((error) => {
        if (DEBUG) console.error("Command failed:", error);
    });
});

