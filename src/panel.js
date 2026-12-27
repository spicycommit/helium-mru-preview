const wrap = document.querySelector(".wrap");

function columnsFor(count) {
    const rows = Math.max(1, Math.ceil(count / 5));
    return Math.max(1, Math.ceil(count / rows));
}
let items = [];
let index = 0;
let sessionId = null;
let watchdogTimer = null;

function resetWatchdog() {
    clearTimeout(watchdogTimer);
    watchdogTimer = setTimeout(() => {
        chrome.runtime.sendMessage({ type: "panel-expire", sessionId });
    }, 30000);
}

function scrollSelectedIntoView() {
    const selectedCard = wrap.querySelector(".card.selected");
    if (selectedCard) {
        wrap.scrollTop =
            selectedCard.offsetTop - wrap.clientHeight / 2 + selectedCard.clientHeight / 2;
    }
}

function animateRemainingCards(beforeRects) {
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
}

function closeTab(itemIndex) {
    const item = items[itemIndex];
    if (!item) return;

    const card = [...wrap.querySelectorAll(".card:not(.closing)")].find(
        (candidate) => Number(candidate.dataset.index) === itemIndex
    );

    items.splice(itemIndex, 1);

    if (!items.length) {
        chrome.runtime.sendMessage({
            type: "panel-close-tab",
            tabId: item.id,
            sessionId,
        });
        return;
    }

    if (itemIndex < index) index -= 1;
    if (index >= items.length) index = items.length - 1;

    chrome.runtime.sendMessage({
        type: "panel-close-tab",
        tabId: item.id,
        sessionId,
    });

    if (!card) {
        render();
        return;
    }

    card.dataset.closing = "1";
    card.classList.remove("selected");
    card.classList.add("closing");

    [...wrap.querySelectorAll(".card:not(.closing)")].forEach((remainingCard, remainingIndex) => {
        remainingCard.dataset.index = String(remainingIndex);
        remainingCard.classList.toggle("selected", remainingIndex === index);
    });

    resetWatchdog();

    setTimeout(() => {
        if (!card.isConnected) return;

        const beforeRects = new Map(
            [...wrap.querySelectorAll(".card:not(.closing)")].map((remainingCard) => [
                remainingCard,
                remainingCard.getBoundingClientRect(),
            ])
        );

        card.remove();
        document.querySelector(".panel").style.setProperty("--cols", columnsFor(items.length));
        animateRemainingCards(beforeRects);
        scrollSelectedIntoView();
    }, 150);
}

function render() {
    wrap.innerHTML = "";

    document.querySelector(".panel").style.setProperty("--cols", columnsFor(items.length));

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

    items.forEach((item, itemIndex) => {
        const card = document.createElement("div");
        card.className = itemIndex === index ? "card selected" : "card";
        card.dataset.index = String(itemIndex);
        card.dataset.tabId = String(item.id);
        card.style.setProperty("--delay", `${Math.min(itemIndex, 10) * 18}ms`);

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
            closeTab(Number(card.dataset.index));
        });

        card.addEventListener("mousedown", (event) => {
            if (event.button === 1) {
                event.preventDefault();
                event.stopPropagation();
                closeTab(Number(card.dataset.index));
            }
        });

        card.addEventListener("auxclick", (event) => {
            if (event.button === 1) {
                event.preventDefault();
                event.stopPropagation();
            }
        });

        card.addEventListener("click", () => commit(Number(card.dataset.index)));
        wrap.appendChild(card);
    });

    scrollSelectedIntoView();
    resetWatchdog();
}

function updateSelection(newIndex) {
    index = newIndex;

    const cards = wrap.querySelectorAll(".card:not(.closing)");
    if (cards.length !== items.length) {
        render();
        return;
    }

    cards.forEach((card, cardIndex) => {
        card.classList.toggle("selected", cardIndex === index);
    });

    scrollSelectedIntoView();
    resetWatchdog();
}

function move(step) {
    if (!items.length) return;
    updateSelection((index + step + items.length) % items.length);
    chrome.runtime.sendMessage({ type: "panel-select", index, sessionId });
}

function commit(selectedIndex = index) {
    clearTimeout(watchdogTimer);
    chrome.runtime.sendMessage({ type: "panel-commit", index: selectedIndex, sessionId });
}

function cancel() {
    clearTimeout(watchdogTimer);
    chrome.runtime.sendMessage({ type: "panel-cancel", sessionId });
}

chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "panel-update") {
        sessionId = message.sessionId;
        items = message.items || [];
        index = message.index || 0;
        render();
    }

    if (message?.type === "panel-index") {
        if (message.sessionId !== sessionId) return;
        updateSelection(message.index || 0);
    }
});

document.addEventListener("keyup", (event) => {
    if (event.key === "Control") commit(null);
});

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") cancel();
    if (event.key === "ArrowRight" || event.key === "ArrowDown") move(1);
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") move(-1);
    if (event.key === "Enter") commit();
});

(async () => {
    const response = await chrome.runtime.sendMessage({ type: "panel-ready" });
    if (response) {
        sessionId = response.sessionId;
        items = response.items || [];
        index = response.index || 0;
        render();
    }
})();

