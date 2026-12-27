
"use strict";

// =====================================
// PCN INSTITUTIONAL MAIL
// FRONTEND APPLICATION
// =====================================

const loginPage = document.getElementById("loginPage");
const mailApp = document.getElementById("mailApp");
const loginForm = document.getElementById("loginForm");

const messageList = document.getElementById("messageList");
const messageView = document.getElementById("messageView");
const messageDetails = document.getElementById("messageDetails");

const composeModal = document.getElementById("composeModal");
const composeForm = document.getElementById("composeForm");
const searchInput = document.getElementById("searchInput");

const PAGE_SIZE = 30;

const FOLDER_NAMES = {
  inbox: "Inbox",
  starred: "Starred",
  sent: "Sent",
  drafts: "Drafts",
  spam: "Spam",
  trash: "Trash"
};

const SUPPORTED_FOLDERS = [
  "inbox",
  "sent",
  "drafts",
  "spam",
  "trash"
];

let currentFolder = "inbox";
let currentUser = null;
let currentDraftUid = null;
let messages = [];

let loadingFolder = false;
let loadingMore = false;
let searchLoadingMore = false;

let nextBefore = {};
let hasMore = {};

let activeSearch = "";
let searchNextBefore = null;
let searchHasMore = false;
let searchRequestId = 0;
let searchTimer = null;


// =====================================
// API HELPER
// =====================================

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Something went wrong.");
  }

  return data;
}


// =====================================
// GENERAL HELPERS
// =====================================

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function formatDate(value) {
  if (!value) return "";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric"
  });
}

function showLoading(message) {
  messageList.innerHTML = `
    <p style="padding:30px;text-align:center;color:#75849a">
      ${escapeHTML(message)}
    </p>
  `;

  messageList.classList.remove("hidden");
  messageView.classList.add("hidden");
}

function resetPagination() {
  SUPPORTED_FOLDERS.forEach(folder => {
    nextBefore[folder] = null;
    hasMore[folder] = false;
  });

  searchNextBefore = null;
  searchHasMore = false;
}

function folderEndpoint(folder) {
  if (folder === "inbox") return "/api/inbox";
  if (folder === "sent") return "/api/sent";

  return `/api/folder/${encodeURIComponent(folder)}`;
}

function mapMailboxMessage(message, folder) {
  const isInbox = folder === "inbox";

  return {
    id: message.uid,
    sender: message.fromName || message.from || currentUser,
    email: isInbox
      ? (message.from || "")
      : (message.to || ""),
    subject: message.subject || "(No subject)",
    preview: `Message in ${FOLDER_NAMES[folder]}`,
    date: formatDate(message.date),
    folder,
    unread: Boolean(message.unread),
    starred: Boolean(message.starred)
  };
}

function mapSearchMessage(message, folder) {
  return mapMailboxMessage(message, folder);
}


// =====================================
// LOGIN AND DISPLAY
// =====================================

function showLogin() {
  loginPage.classList.remove("hidden");
  mailApp.classList.add("hidden");

  currentUser = null;
  currentDraftUid = null;
  messages = [];

  activeSearch = "";
  searchRequestId++;

  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }

  if (searchInput) searchInput.value = "";

  resetPagination();
}

function showApp(email) {
  currentUser = email;

  loginPage.classList.add("hidden");
  mailApp.classList.remove("hidden");

  document.getElementById("userEmail").textContent = email;

  currentFolder = "inbox";

  document.querySelectorAll(".nav-item").forEach(item => {
    item.classList.toggle(
      "active",
      item.dataset.folder === "inbox"
    );
  });
}


// =====================================
// LOGIN FORM
// =====================================

loginForm.addEventListener("submit", async function(event) {
  event.preventDefault();

  const emailInput = document.getElementById("email");
  const passwordInput = document.getElementById("password");

  const email = emailInput.value.trim();
  const password = passwordInput.value;

  if (!email || !password) {
    alert("Please enter your institutional email and password.");
    return;
  }

  const submitButton = loginForm.querySelector(
    'button[type="submit"]'
  );

  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = "Signing in...";
  }

  try {
    const result = await apiRequest("/api/login", {
      method: "POST",
      body: JSON.stringify({ email, password })
    });

    if (!result.email) {
      throw new Error("Login response was incomplete.");
    }

    showApp(result.email);
    passwordInput.value = "";

    await loadFolder("inbox");

  } catch (error) {
    alert("Login failed: " + error.message);
    emailInput.value = email;
    passwordInput.value = "";

  } finally {
    if (submitButton) {
      submitButton.disabled = false;
      submitButton.textContent = "Sign In";
    }
  }
});


// =====================================
// LOAD EMAIL FOLDER
// =====================================

async function loadFolder(folder, loadMore = false) {
  if (!SUPPORTED_FOLDERS.includes(folder)) return;

  if (loadingFolder || loadingMore) return;

  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }

  activeSearch = "";
  searchNextBefore = null;
  searchHasMore = false;
  searchRequestId++;

  if (searchInput) searchInput.value = "";

  currentFolder = folder;

  if (loadMore) {
    loadingMore = true;
  } else {
    loadingFolder = true;
    messages = [];
    nextBefore[folder] = null;
    hasMore[folder] = false;

    showLoading(`Loading your ${FOLDER_NAMES[folder]} messages...`);
  }

  try {
    const endpoint = folderEndpoint(folder);
    const before = loadMore ? nextBefore[folder] : null;

    if (loadMore && !before) {
      hasMore[folder] = false;
      renderMessages();
      return;
    }

    const params = new URLSearchParams();
    params.set("limit", String(PAGE_SIZE));

    if (before !== null) {
      params.set("before", String(before));
    }

    const result = await apiRequest(
      `${endpoint}?${params.toString()}`
    );

    const newMessages = (result.messages || []).map(message =>
      mapMailboxMessage(message, folder)
    );

    if (loadMore) {
      const existingIds = new Set(
        messages
          .filter(message => message.folder === folder)
          .map(message => String(message.id))
      );

      messages = messages.concat(
        newMessages.filter(
          message => !existingIds.has(String(message.id))
        )
      );
    } else {
      messages = newMessages;
    }

    nextBefore[folder] = result.nextBefore ?? null;
    hasMore[folder] = Boolean(result.hasMore);

    renderMessages();

  } catch (error) {
    if (!loadMore) {
      messageList.innerHTML = `
        <p style="padding:30px;text-align:center;color:#c0392b">
          ${escapeHTML(error.message)}
        </p>
      `;
    } else {
      alert(
        `Unable to load more ${FOLDER_NAMES[folder]} messages: ` +
        error.message
      );
    }

  } finally {
    loadingFolder = false;
    loadingMore = false;
  }
}


// =====================================
// LOAD STARRED EMAILS
// =====================================

async function loadStarred(loadMore = false) {
  if (loadingFolder || loadingMore) return;

  currentFolder = "starred";
  activeSearch = "";

  if (searchInput) searchInput.value = "";

  if (loadMore) {
    loadingMore = true;
  } else {
    loadingFolder = true;
    messages = [];
    showLoading("Loading your starred messages...");
  }

  try {
    const params = new URLSearchParams();
    params.set("limit", String(PAGE_SIZE));

    if (loadMore && nextBefore.starred) {
      params.set("before", String(nextBefore.starred));
    }

    const result = await apiRequest(
      `/api/starred?${params.toString()}`
    );

    const newMessages = (result.messages || []).map(message =>
      mapMailboxMessage(message, message.folder)
    );

    if (loadMore) {
      const existingIds = new Set(
        messages.map(message =>
          `${message.folder}:${message.id}`
        )
      );

      messages = messages.concat(
        newMessages.filter(message =>
          !existingIds.has(`${message.folder}:${message.id}`)
        )
      );
    } else {
      messages = newMessages;
    }

    nextBefore.starred = result.nextBefore ?? null;
    hasMore.starred = Boolean(result.hasMore);

    renderMessages();

  } catch (error) {
    messageList.innerHTML = `
      <p style="padding:30px;text-align:center;color:#c0392b">
        ${escapeHTML(error.message)}
      </p>
    `;

  } finally {
    loadingFolder = false;
    loadingMore = false;
  }
}


// =====================================
// LOAD MORE EMAILS
// =====================================

async function loadMoreMessages() {
  if (currentFolder === "starred") {
    await loadStarred(true);
    return;
  }

  if (activeSearch) {
    await loadMoreSearchResults();
    return;
  }

  if (loadingMore || !hasMore[currentFolder]) return;

  await loadFolder(currentFolder, true);
}


// =====================================
// LOGOUT
// =====================================

document.getElementById("logoutBtn").addEventListener(
  "click",
  async function() {
    try {
      await apiRequest("/api/logout", {
        method: "POST",
        body: JSON.stringify({})
      });
    } catch (error) {
      console.error("Logout error:", error.message);
    }

    showLogin();
    loginForm.reset();
    composeForm.reset();
    composeModal.classList.add("hidden");
  }
);


// =====================================
// MESSAGE ACTION BUTTONS
// =====================================

function createActionButton(label, title, onClick, color = "#174477") {
  const button = document.createElement("button");

  button.type = "button";
  button.textContent = label;
  button.title = title;

  button.style.cssText = `
    border:1px solid #d8e1ec;
    background:#ffffff;
    color:${color};
    border-radius:6px;
    padding:7px 10px;
    cursor:pointer;
    font-size:13px;
    white-space:nowrap;
  `;

  button.addEventListener("click", function(event) {
    event.stopPropagation();
    onClick();
  });

  return button;
}

async function refreshCurrentFolder() {
  if (currentFolder === "starred") {
    await loadStarred();
  } else {
    await loadFolder(currentFolder);
  }
}


// =====================================


// RENDER MESSAGE LIST
// =====================================

function renderMessages() {
  const search = searchInput.value.trim().toLowerCase();

  let filtered = messages.filter(message => {
    if (currentFolder === "starred") {
      return message.starred;
    }

    return message.folder === currentFolder;
  });

  if (!activeSearch) {
    filtered = filtered.filter(message =>
      message.sender.toLowerCase().includes(search) ||
      message.email.toLowerCase().includes(search) ||
      message.subject.toLowerCase().includes(search)
    );
  }

  messageList.innerHTML = "";

  document.getElementById("folderTitle").textContent =
    FOLDER_NAMES[currentFolder] || currentFolder;

  document.getElementById("messageCount").textContent =
    `${filtered.length} messages`;

  updateUnreadCount();

  filtered.forEach(message => {
    const item = document.createElement("div");

    item.className =
      "message" + (message.unread ? " unread" : "");

    item.style.cssText = `
      display:flex;
      align-items:center;
      gap:12px;
      cursor:pointer;
    `;

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent =
      message.sender.charAt(0).toUpperCase();

    const info = document.createElement("div");
    info.className = "message-info";
    info.style.flex = "1";
    info.style.minWidth = "0";

    info.innerHTML = `
      <h4>${escapeHTML(message.sender)}</h4>
      <p>
        ${escapeHTML(message.subject)}
        — ${escapeHTML(message.preview)}
      </p>
    `;

    const date = document.createElement("div");
    date.className = "message-date";
    date.textContent = message.date;

    const actions = document.createElement("div");
    actions.style.cssText = `
      display:flex;
      align-items:center;
      gap:5px;
      flex-wrap:wrap;
    `;

    // Star / Unstar
    const starButton = createActionButton(
      message.starred ? "★" : "☆",
      message.starred ? "Remove star" : "Star email",
      () => toggleStar(message),
      message.starred ? "#d69e00" : "#174477"
    );

    starButton.style.fontSize = "19px";
    starButton.style.border = "none";

    actions.appendChild(starButton);

    // Folder-specific actions
    if (message.folder === "spam") {
      actions.appendChild(
        createActionButton(
          "Restore",
          "Move this email to Inbox",
          () => restoreMessage(message, "spam")
        )
      );

    } else if (message.folder === "trash") {
      actions.appendChild(
        createActionButton(
          "Restore",
          "Restore this email to Inbox",
          () => restoreMessage(message, "trash")
        )
      );

      actions.appendChild(
        createActionButton(
          "Delete permanently",
          "Permanently delete this email",
          () => permanentlyDeleteMessage(message),
          "#b42318"
        )
      );

    } else if (message.folder === "drafts") {
      actions.appendChild(
        createActionButton(
          "Delete",
          "Delete this saved draft",
          () => removeDraft(message),
          "#b42318"
        )
      );

    } else {
      actions.appendChild(
        createActionButton(
          "Delete",
          "Move this email to Trash",
          () => deleteMessage(message),
          "#b42318"
        )
      );
    }

    item.appendChild(avatar);
    item.appendChild(info);
    item.appendChild(date);
    item.appendChild(actions);

    item.addEventListener("click", () => {
      openMessage(message.id, message.folder);
    });

    messageList.appendChild(item);
  });

  if (filtered.length === 0) {
    messageList.innerHTML = `
      <p style="padding:30px;text-align:center;color:#75849a">
        No messages found.
      </p>
    `;
  }

  const canLoadMore = currentFolder === "starred"
    ? Boolean(hasMore.starred)
    : activeSearch
      ? searchHasMore
      : Boolean(hasMore[currentFolder]);

  if (canLoadMore) {
    const loadMoreButton = document.createElement("button");

    loadMoreButton.id = "loadMoreBtn";
    loadMoreButton.type = "button";
    loadMoreButton.textContent = "Load More";

    loadMoreButton.style.cssText = `
      display:block;
      margin:20px auto;
      padding:12px 28px;
      background:#174477;
      color:#ffffff;
      border:none;
      border-radius:6px;
      cursor:pointer;
    `;

    loadMoreButton.addEventListener("click", loadMoreMessages);
    messageList.appendChild(loadMoreButton);
  }

  messageList.classList.remove("hidden");
  messageView.classList.add("hidden");
}


// =====================================
// STAR / UNSTAR EMAIL
// =====================================

async function toggleStar(message) {
  const newStatus = !message.starred;

  try {
    await apiRequest(
      `/api/message/${encodeURIComponent(message.id)}/star`,
      {
        method: "POST",
        body: JSON.stringify({
          folder: message.folder,
          starred: newStatus
        })
      }
    );

    message.starred = newStatus;

    if (currentFolder === "starred" && !newStatus) {
      messages = messages.filter(item =>
        !(
          String(item.id) === String(message.id) &&
          item.folder === message.folder
        )
      );
    }

    renderMessages();

  } catch (error) {
    alert("Unable to update star: " + error.message);
  }
}


// =====================================
// DELETE EMAIL - MOVE TO TRASH
// =====================================

async function deleteMessage(message) {
  const confirmed = confirm(
    "Move this email to Trash?"
  );

  if (!confirmed) return;

  try {
    await apiRequest(
      `/api/message/${encodeURIComponent(message.id)}/delete`,
      {
        method: "POST",
        body: JSON.stringify({
          folder: message.folder
        })
      }
    );

    alert("Email moved to Trash.");
    await refreshCurrentFolder();

  } catch (error) {
    alert("Unable to delete this email: " + error.message);
  }
}


// =====================================
// RESTORE SPAM OR TRASH EMAIL
// =====================================

async function restoreMessage(message, source) {
  const confirmed = confirm(
    "Restore this email to your Inbox?"
  );

  if (!confirmed) return;

  const endpoint = source === "spam"
    ? "restore-spam"
    : "restore-trash";

  try {
    await apiRequest(
      `/api/message/${encodeURIComponent(message.id)}/${endpoint}`,
      {
        method: "POST",
        body: JSON.stringify({})
      }
    );

    alert("Email restored to Inbox.");
    await refreshCurrentFolder();

  } catch (error) {
    alert("Unable to restore this email: " + error.message);
  }
}


// =====================================
// PERMANENTLY DELETE EMAIL
// =====================================

async function permanentlyDeleteMessage(message) {
  const confirmed = confirm(
    "Permanently delete this email? This action cannot be undone."
  );

  if (!confirmed) return;

  try {
    await apiRequest(
      `/api/message/${encodeURIComponent(message.id)}/permanent`,
      {
        method: "DELETE"
      }
    );

    alert("Email permanently deleted.");
    await refreshCurrentFolder();

  } catch (error) {
    alert("Unable to permanently delete this email: " + error.message);
  }
}


// =====================================
// DELETE SAVED DRAFT
// =====================================

async function removeDraft(message) {
  const confirmed = confirm(
    "Delete this saved draft? This action cannot be undone."
  );

  if (!confirmed) return;

  try {
    await apiRequest(
      `/api/drafts/${encodeURIComponent(message.id)}`,
      {
        method: "DELETE"
      }
    );

    alert("Draft deleted.");
    await refreshCurrentFolder();

  } catch (error) {
    alert("Unable to delete this draft: " + error.message);
  }
}


// =====================================
// OPEN AND DISPLAY EMAIL
// =====================================

async function openMessage(id, messageFolder) {
  const message = messages.find(item =>
    String(item.id) === String(id) &&
    item.folder === messageFolder
  );

  if (!message) return;

  messageList.classList.add("hidden");
  messageView.classList.remove("hidden");

  messageDetails.innerHTML = `
    <p style="padding:30px;text-align:center;color:#75849a">
      Loading email content...
    </p>
  `;

  const folder = message.folder || currentFolder;

  try {
    const result = await apiRequest(
      `/api/message/${encodeURIComponent(id)}` +
      `?folder=${encodeURIComponent(folder)}`
    );

    const email = result.message;

    // Opening a draft takes the user back to the compose window.
    if (folder === "drafts") {
      currentDraftUid = String(id);

      document.getElementById("recipient").value = email.to || "";
      document.getElementById("cc").value = email.cc || "";
      document.getElementById("bcc").value = email.bcc || "";
      document.getElementById("subject").value = email.subject || "";
      document.getElementById("body").value = email.text || "";

      document.getElementById("sendStatus").textContent =
        "You are editing a saved draft.";

      messageView.classList.add("hidden");
      messageList.classList.remove("hidden");
      composeModal.classList.remove("hidden");

      return;
    }

    message.unread = false;

    messageDetails.innerHTML = `
      <div class="email-header">
        <h2>${escapeHTML(email.subject)}</h2>
        <p><strong>From:</strong> ${escapeHTML(email.from)}</p>
        <p><strong>To:</strong> ${escapeHTML(email.to)}</p>

        ${email.cc ? `
          <p><strong>CC:</strong> ${escapeHTML(email.cc)}</p>
        ` : ""}

        ${email.bcc ? `
          <p><strong>BCC:</strong> ${escapeHTML(email.bcc)}</p>
        ` : ""}

        <p><strong>Date:</strong> ${escapeHTML(formatDate(email.date))}</p>
      </div>

      <hr>

      <div id="emailContent" style="margin-top:20px;"></div>
      <div id="emailAttachments"></div>
    `;

    const content = document.getElementById("emailContent");

    if (email.html) {
      const frame = document.createElement("iframe");

      frame.setAttribute("sandbox", "");
      frame.setAttribute("title", "Email content");
      frame.setAttribute("referrerpolicy", "no-referrer");

      frame.style.width = "100%";
      frame.style.minHeight = "500px";
      frame.style.border = "none";
      frame.style.background = "#ffffff";

      frame.srcdoc = `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            * { box-sizing: border-box; }

            body {
              font-family: Arial, sans-serif;
              font-size: 15px;
              line-height: 1.65;
              color: #333;
              margin: 16px;
              overflow-wrap: anywhere;
              word-break: break-word;
            }

            img {
              max-width: 100%;
              height: auto;
            }

            table {
              max-width: 100%;
              border-collapse: collapse;
            }

            td, th, a {
              overflow-wrap: anywhere;
            }
          </style>
        </head>
        <body>${email.html}</body>
        </html>
      `;

      content.appendChild(frame);

    } else {
      const plainText = document.createElement("pre");

      plainText.textContent =
        email.text || "No readable email content found.";

      plainText.style.whiteSpace = "pre-wrap";
      plainText.style.overflowWrap = "anywhere";
      plainText.style.fontFamily = "Arial, sans-serif";
      plainText.style.lineHeight = "1.7";

      content.appendChild(plainText);
    }

    // Attachments
    if (email.attachments && email.attachments.length) {
      const attachmentArea = document.getElementById(
        "emailAttachments"
      );

      attachmentArea.innerHTML = `
        <hr>
        <h4 style="margin-bottom:15px;">
          Attachments (${email.attachments.length})
        </h4>

        <div style="
          display:flex;
          flex-direction:column;
          gap:12px;
        ">
          ${email.attachments.map(file => `
            <div style="
              display:flex;
              align-items:center;
              justify-content:space-between;
              gap:15px;
              padding:14px;
              border:1px solid #dce4ee;
              border-radius:8px;
              background:#f8fafc;
            ">

              <div style="min-width:0;">
                <strong style="overflow-wrap:anywhere;">
                  ${escapeHTML(file.filename)}
                </strong>

                <p style="
                  margin:5px 0 0;
                  font-size:12px;
                  color:#75849a;
                ">
                  ${Math.round(file.size / 1024)} KB
                </p>
              </div>

              <a
                href="/api/message/${encodeURIComponent(email.uid)}/attachment/${encodeURIComponent(file.index)}?folder=${encodeURIComponent(folder)}"
                download="${escapeHTML(file.filename)}"
                style="
                  display:inline-block;
                  padding:9px 15px;
                  background:#174477;
                  color:white;
                  border-radius:6px;
                  text-decoration:none;
                  font-size:13px;
                  white-space:nowrap;
                "
              >
                Download
              </a>
            </div>
          `).join("")}
        </div>
      `;
    }

    updateUnreadCount();

  } catch (error) {
    messageDetails.innerHTML = `
      <p style="padding:30px;color:#c0392b;">
        Unable to open this email: ${escapeHTML(error.message)}
      </p>
    `;
  }
}


// =====================================
// UNREAD COUNT
// =====================================

function updateUnreadCount() {
  const unread = messages.filter(message =>
    message.folder === "inbox" && message.unread
  ).length;

  document.getElementById("unreadCount").textContent = unread;
}


// =====================================
// BACK TO MESSAGE LIST
// =====================================

document.getElementById("backBtn").addEventListener(
  "click",
  function() {
    renderMessages();
  }
);


// =====================================
// FOLDER NAVIGATION
// =====================================

document.querySelectorAll(".nav-item").forEach(button => {
  button.addEventListener("click", async function() {
    const folder = button.dataset.folder;

    if (!folder) return;

    document.querySelectorAll(".nav-item").forEach(item => {
      item.classList.remove("active");
    });

    button.classList.add("active");

    if (folder === "starred") {
      await loadStarred();
      return;
    }

    if (SUPPORTED_FOLDERS.includes(folder)) {
      await loadFolder(folder);
    }
  });
});


// =====================================
// SEARCH INPUT
// =====================================

searchInput.addEventListener("input", function() {
  const query = searchInput.value.trim();

  if (searchTimer) {
    clearTimeout(searchTimer);
  }

  if (currentFolder === "starred") {
    activeSearch = "";
    renderMessages();
    return;
  }

  if (!SUPPORTED_FOLDERS.includes(currentFolder)) {
    activeSearch = "";
    renderMessages();
    return;
  }

  if (!query) {
    activeSearch = "";
    searchNextBefore = null;
    searchHasMore = false;

    loadFolder(currentFolder);
    return;
  }

  searchTimer = setTimeout(() => {
    searchMessages(query);
  }, 350);
});


// =====================================
// SERVER-SIDE EMAIL SEARCH
// =====================================

async function searchMessages(query, before = null, append = false) {
  const folder = currentFolder;

  if (!SUPPORTED_FOLDERS.includes(folder) || !query) return;

  const requestId = ++searchRequestId;

  if (!append) {
    activeSearch = query;
    searchNextBefore = null;
    searchHasMore = false;
    messages = [];

    showLoading(`Searching your ${FOLDER_NAMES[folder]} folder...`);

  } else {
    searchLoadingMore = true;

    const button = document.getElementById("loadMoreBtn");

    if (button) {
      button.disabled = true;
      button.textContent = "Searching...";
    }
  }

  try {
    const params = new URLSearchParams({
      q: query,
      folder
    });

    if (before !== null) {
      params.set("before", String(before));
    }

    const result = await apiRequest(
      `/api/search?${params.toString()}`
    );

    if (requestId !== searchRequestId) return;

    const foundMessages = (result.messages || []).map(message =>
      mapSearchMessage(message, folder)
    );

    if (append) {
      const existingIds = new Set(
        messages.map(message => String(message.id))
      );

      messages = messages.concat(
        foundMessages.filter(message =>
          !existingIds.has(String(message.id))
        )
      );
    } else {
      messages = foundMessages;
    }

    activeSearch = query;
    searchNextBefore = result.nextBefore ?? null;
    searchHasMore = Boolean(result.hasMore);

    renderMessages();

  } catch (error) {
    if (requestId !== searchRequestId) return;

    messageList.innerHTML = `
      <p style="padding:30px;text-align:center;color:#c0392b">
        ${escapeHTML(error.message)}
      </p>
    `;

  } finally {
    if (append) {
      searchLoadingMore = false;
    }
  }
}

async function loadMoreSearchResults() {
  if (
    searchLoadingMore ||
    !searchHasMore ||
    !searchNextBefore
  ) {
    return;
  }

  await searchMessages(
    activeSearch,
    searchNextBefore,
    true
  );
}


// =====================================
// COMPOSE WINDOW
// =====================================

document.getElementById("composeBtn").addEventListener(
  "click",
  function() {
    composeForm.reset();
    currentDraftUid = null;
    composeModal.classList.remove("hidden");
    document.getElementById("sendStatus").textContent = "";
  }
);

document.getElementById("closeCompose").addEventListener(
  "click",
  function() {
    composeModal.classList.add("hidden");
  }
);


// =====================================
// SAVE OR UPDATE DRAFT
// =====================================

document.getElementById("saveDraftBtn").addEventListener(
  "click",
  async function() {
    const saveButton = document.getElementById("saveDraftBtn");
    const status = document.getElementById("sendStatus");

    const attachmentInput = document.getElementById("attachments");
    const files = Array.from(attachmentInput.files || []);

    if (files.length > 5) {
      status.textContent = "You can attach a maximum of 5 files.";
      return;
    }

    const oversizedFile = files.find(
      file => file.size > 10 * 1024 * 1024
    );

    if (oversizedFile) {
      status.textContent =
        `${oversizedFile.name} exceeds the 10 MB attachment limit.`;
      return;
    }

    const totalSize = files.reduce(
      (total, file) => total + file.size,
      0
    );

    if (totalSize > 20 * 1024 * 1024) {
      status.textContent =
        "Your combined attachments cannot exceed 20 MB.";
      return;
    }

    const formData = new FormData();

    formData.append(
      "to",
      document.getElementById("recipient").value.trim()
    );

    formData.append(
      "cc",
      document.getElementById("cc").value.trim()
    );

    formData.append(
      "bcc",
      document.getElementById("bcc").value.trim()
    );

    formData.append(
      "subject",
      document.getElementById("subject").value.trim()
    );

    formData.append(
      "message",
      document.getElementById("body").value
    );

    if (currentDraftUid) {
      formData.append("draftUid", currentDraftUid);
    }

    files.forEach(file => {
      formData.append("attachments", file);
    });

    saveButton.disabled = true;
    saveButton.textContent = "Saving...";
    status.textContent = "Saving your draft. Please wait...";

    try {
      const response = await fetch("/api/drafts", {
        method: "POST",
        credentials: "same-origin",
        body: formData
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          result.error || "Your draft could not be saved."
        );
      }

      status.textContent =
        result.message || "Your draft has been saved.";

      alert(status.textContent);

      composeForm.reset();
      currentDraftUid = null;
      composeModal.classList.add("hidden");

      if (currentFolder === "drafts") {
        await loadFolder("drafts");
      }

    } catch (error) {
      status.textContent = error.message;

    } finally {
      saveButton.disabled = false;
      saveButton.textContent = "Save Draft";
    }
  }
);


// =====================================
// SEND EMAIL
// =====================================

composeForm.addEventListener("submit", async function(event) {
  event.preventDefault();

  const sendButton = document.getElementById("sendBtn");
  const status = document.getElementById("sendStatus");

  const recipient = document.getElementById("recipient").value.trim();
  const cc = document.getElementById("cc").value.trim();
  const bcc = document.getElementById("bcc").value.trim();
  const subject = document.getElementById("subject").value.trim();
  const body = document.getElementById("body").value;

  const attachmentInput = document.getElementById("attachments");
  const files = Array.from(attachmentInput.files || []);

  if (!recipient) {
    status.textContent = "Please enter a recipient.";
    return;
  }

  if (!body.trim()) {
    status.textContent = "Please write your message.";
    return;
  }

  if (files.length > 5) {
    status.textContent = "You can attach a maximum of 5 files.";
    return;
  }

  const oversizedFile = files.find(
    file => file.size > 10 * 1024 * 1024
  );

  if (oversizedFile) {
    status.textContent =
      `${oversizedFile.name} exceeds the 10 MB attachment limit.`;
    return;
  }

  const totalSize = files.reduce(
    (total, file) => total + file.size,
    0
  );

  if (totalSize > 20 * 1024 * 1024) {
    status.textContent =
      "Your combined attachments cannot exceed 20 MB.";
    return;
  }

  const formData = new FormData();

  formData.append("to", recipient);
  formData.append("cc", cc);
  formData.append("bcc", bcc);
  formData.append("subject", subject);
  formData.append("message", body);

  // Identify the saved draft being sent.
  // The backend deletes it only after successful sending.
  if (currentDraftUid) {
    formData.append("draftUid", currentDraftUid);
  }

  files.forEach(file => {
    formData.append("attachments", file);
  });

  sendButton.disabled = true;
  sendButton.textContent = "Sending...";
  status.textContent = "Sending your email. Please wait...";

  try {
    const response = await fetch("/api/send", {
      method: "POST",
      credentials: "same-origin",
      body: formData
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        result.error || "Your email could not be sent."
      );
    }

    status.textContent = result.message ||
      "Your email has been sent.";

    alert(status.textContent);

    composeForm.reset();
    currentDraftUid = null;
    composeModal.classList.add("hidden");

    if (currentFolder === "sent") {
      if (activeSearch) {
        await searchMessages(activeSearch);
      } else {
        await loadFolder("sent");
      }
    }

    if (currentFolder === "drafts") {
      await loadFolder("drafts");
    }

  } catch (error) {
    status.textContent = error.message;

  } finally {
    sendButton.disabled = false;
    sendButton.textContent = "Send Message";
  }
});


// =====================================
// INITIAL STATE
// =====================================

showLogin();
