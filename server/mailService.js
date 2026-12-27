
"use strict";

const { ImapFlow } = require("imapflow");
const { simpleParser } = require("mailparser");
const sanitizeHtml = require("sanitize-html");
const nodemailer = require("nodemailer");
const MailComposer = require("nodemailer/lib/mail-composer");

// =====================================
// IMAP CONNECTION
// =====================================

function createImapClient(email, password) {
  return new ImapFlow({
    host: process.env.IMAP_HOST || "mail.pcnonline.ng",
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: {
      user: email,
      pass: password
    },
    logger: false
  });
}

// =====================================
// VERIFY MAILBOX
// =====================================

async function verifyMailbox(email, password) {
  const client = createImapClient(email, password);

  try {
    await client.connect();
    return true;
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// MAILBOX / FOLDER DISCOVERY
// =====================================

const FOLDER_DEFINITIONS = {
  inbox: {
    specialUse: "\\Inbox",
    names: ["inbox"]
  },
  sent: {
    specialUse: "\\Sent",
    names: ["sent", "sent items", "sent messages", "sent mail"]
  },
  drafts: {
    specialUse: "\\Drafts",
    names: ["drafts", "draft"]
  },
  spam: {
    specialUse: "\\Junk",
    names: ["spam", "junk", "junk email", "bulk mail"]
  },
  trash: {
    specialUse: "\\Trash",
    names: ["trash", "deleted items", "deleted messages", "bin"]
  }
};

const MANAGEABLE_FOLDERS = Object.keys(FOLDER_DEFINITIONS);

function getMailboxName(mailbox) {
  return String(
    mailbox.name ||
    (mailbox.path ? mailbox.path.split("/").pop() : "")
  ).toLowerCase();
}

async function findMailbox(client, folder) {
  const definition = FOLDER_DEFINITIONS[folder];

  if (!definition) {
    throw new Error("Unsupported mailbox folder.");
  }

  const mailboxes = await client.list();

  let mailbox = mailboxes.find(item =>
    String(item.specialUse || "").toLowerCase() ===
    definition.specialUse.toLowerCase()
  );

  if (!mailbox) {
    mailbox = mailboxes.find(item =>
      definition.names.includes(getMailboxName(item))
    );
  }

  if (!mailbox && folder === "inbox") {
    return "INBOX";
  }

  return mailbox ? mailbox.path : null;
}

async function findSentMailbox(client) {
  return findMailbox(client, "sent");
}

// =====================================
// COMMON HELPERS
// =====================================

function validateUid(uid) {
  const value = Number(uid);

  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error("Invalid message reference.");
  }

  return value;
}

function validateFolder(folder) {
  if (!MANAGEABLE_FOLDERS.includes(folder)) {
    throw new Error("Unsupported mailbox folder.");
  }

  return folder;
}

async function openRequiredMailbox(client, folder) {
  const mailboxPath = await findMailbox(client, folder);

  if (!mailboxPath) {
    throw new Error(
      `The ${folder} folder could not be found in this mailbox.`
    );
  }

  await client.mailboxOpen(mailboxPath);

  return mailboxPath;
}

function emptyPage() {
  return {
    messages: [],
    hasMore: false,
    nextBefore: null
  };
}

// =====================================
// GET MAILBOX FOLDERS
// =====================================

async function getMailboxFolders(email, password) {
  const client = createImapClient(email, password);

  try {
    await client.connect();

    const mailboxes = await client.list();
    const folders = [];

    for (const folder of MANAGEABLE_FOLDERS) {
      const mailboxPath = await findMailbox(client, folder);

      if (mailboxPath) {
        const mailbox = mailboxes.find(
          item => item.path === mailboxPath
        );

        folders.push({
          id: folder,
          name: folder,
          path: mailboxPath,
          specialUse: mailbox?.specialUse || null
        });
      }
    }

    return folders;
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// GENERIC FOLDER MESSAGE RETRIEVAL
// =====================================

async function getFolderEmails(
  email,
  password,
  folder,
  before = null,
  limit = 30
) {
  validateFolder(folder);

  const client = createImapClient(email, password);

  try {
    await client.connect();

    const mailboxPath = await findMailbox(client, folder);

    if (!mailboxPath) {
      return emptyPage();
    }

    const mailbox = await client.mailboxOpen(mailboxPath);
    const total = mailbox.exists || 0;

    if (total === 0) {
      return emptyPage();
    }

    const end = before === null
      ? total
      : Math.min(total, Number(before) - 1);

    if (!Number.isSafeInteger(end) || end < 1) {
      return emptyPage();
    }

    const safeLimit = Math.min(
      Math.max(Number(limit) || 30, 1),
      100
    );

    const start = Math.max(1, end - safeLimit + 1);
    const messages = [];

    for await (const message of client.fetch(
      `${start}:${end}`,
      {
        uid: true,
        envelope: true,
        flags: true,
        internalDate: true
      }
    )) {
      const envelope = message.envelope || {};

      messages.push({
        uid: message.uid,
        folder,
        subject: envelope.subject || "(No subject)",
        from: envelope.from?.[0]?.address || "Unknown sender",
        fromName: envelope.from?.[0]?.name || "",
        to: envelope.to
          ?.map(item => item.address)
          .filter(Boolean)
          .join(", ") || "",
        date: message.internalDate
          ? message.internalDate.toISOString()
          : null,
        unread: !message.flags?.has("\\Seen"),
        starred: Boolean(message.flags?.has("\\Flagged"))
      });
    }

    return {
      messages: messages.reverse(),
      hasMore: start > 1,
      nextBefore: start
    };
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// GET STARRED EMAILS
// =====================================

async function getStarredEmails(
  email,
  password,
  before = null,
  limit = 30
) {
  const client = createImapClient(email, password);

  try {
    await client.connect();

    const safeLimit = Math.min(
      Math.max(Number(limit) || 30, 1),
      100
    );

    const allMessages = [];

    for (const folder of MANAGEABLE_FOLDERS) {
      const mailboxPath = await findMailbox(client, folder);

      if (!mailboxPath) continue;

      await client.mailboxOpen(mailboxPath);

      const uids = await client.search(
        { flagged: true },
        { uid: true }
      );

      if (!uids || !uids.length) continue;

      const sortedUids = uids
        .map(Number)
        .filter(uid => Number.isSafeInteger(uid) && uid > 0)
        .sort((a, b) => b - a);

      const pageUids = before
        ? sortedUids.filter(uid => uid < Number(before))
        : sortedUids;

      for (const uid of pageUids) {
        allMessages.push({ uid, folder });
      }
    }

    allMessages.sort((a, b) => b.uid - a.uid);

    const page = allMessages.slice(0, safeLimit);
    const hasMore = allMessages.length > safeLimit;
    const messages = [];

    for (const item of page) {
      const mailboxPath = await findMailbox(client, item.folder);

      if (!mailboxPath) continue;

      await client.mailboxOpen(mailboxPath);

      for await (const message of client.fetch(
        String(item.uid),
        {
          uid: true,
          envelope: true,
          flags: true,
          internalDate: true
        },
        { uid: true }
      )) {
        const envelope = message.envelope || {};

        messages.push({
          uid: message.uid,
          folder: item.folder,
          subject: envelope.subject || "(No subject)",
          from: envelope.from?.[0]?.address || "Unknown sender",
          fromName: envelope.from?.[0]?.name || "",
          to: envelope.to
            ?.map(address => address.address)
            .filter(Boolean)
            .join(", ") || "",
          date: message.internalDate
            ? message.internalDate.toISOString()
            : null,
          unread: !message.flags?.has("\\Seen"),
          starred: Boolean(message.flags?.has("\\Flagged"))
        });
      }
    }

    return {
      messages,
      hasMore,
      nextBefore: hasMore && page.length
        ? page[page.length - 1].uid
        : null
    };
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// GET INBOX
// =====================================

async function getInbox(email, password, before = null, limit = 30) {
  return getFolderEmails(
    email,
    password,
    "inbox",
    before,
    limit
  );
}

// =====================================
// GET SENT EMAILS
// =====================================

async function getSent(email, password, before = null, limit = 30) {
  return getFolderEmails(
    email,
    password,
    "sent",
    before,
    limit
  );
}

// =====================================
// SEARCH MAILBOX
// =====================================

async function searchEmails(
  email,
  password,
  query,
  folder = "inbox",
  before = null,
  limit = 30
) {
  const cleanQuery = String(query || "").trim();

  if (!cleanQuery) {
    return emptyPage();
  }

  if (cleanQuery.length > 200) {
    throw new Error("Search text must be 200 characters or fewer.");
  }

  validateFolder(folder);

  const client = createImapClient(email, password);

  try {
    await client.connect();

    const mailboxPath = await findMailbox(client, folder);

    if (!mailboxPath) {
      return emptyPage();
    }

    await client.mailboxOpen(mailboxPath);

    const matchingUids = await client.search(
      { text: cleanQuery },
      { uid: true }
    );

    if (!matchingUids || matchingUids.length === 0) {
      return emptyPage();
    }

    let sortedUids = matchingUids
      .map(Number)
      .filter(uid => Number.isSafeInteger(uid) && uid > 0)
      .sort((a, b) => b - a);

    if (before !== null && before !== undefined && before !== "") {
      const cursor = Number(before);

      if (!Number.isSafeInteger(cursor) || cursor < 1) {
        return emptyPage();
      }

      sortedUids = sortedUids.filter(uid => uid < cursor);
    }

    const safeLimit = Math.min(
      Math.max(Number(limit) || 30, 1),
      100
    );

    const pageUids = sortedUids.slice(0, safeLimit);
    const hasMore = sortedUids.length > safeLimit;
    const messages = [];

    if (pageUids.length) {
      for await (const message of client.fetch(
        pageUids.join(","),
        {
          uid: true,
          envelope: true,
          flags: true,
          internalDate: true
        },
        { uid: true }
      )) {
        const envelope = message.envelope || {};

        messages.push({
          uid: message.uid,
          folder,
          subject: envelope.subject || "(No subject)",
          from: envelope.from?.[0]?.address ||
            (folder === "sent" ? email : "Unknown sender"),
          fromName: envelope.from?.[0]?.name || "",
          to: envelope.to
            ?.map(item => item.address)
            .filter(Boolean)
            .join(", ") || "",
          date: message.internalDate
            ? message.internalDate.toISOString()
            : null,
          unread: !message.flags?.has("\\Seen"),
          starred: Boolean(message.flags?.has("\\Flagged"))
        });
      }
    }

    messages.sort((a, b) => Number(b.uid) - Number(a.uid));

    return {
      messages,
      hasMore,
      nextBefore: hasMore && pageUids.length
        ? Math.min(...pageUids)
        : null
    };
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// STAR / UNSTAR EMAIL
// =====================================

async function setEmailStar(
  email,
  password,
  uid,
  folder,
  starred
) {
  validateUid(uid);
  validateFolder(folder);

  if (typeof starred !== "boolean") {
    throw new Error("A valid star status is required.");
  }

  const client = createImapClient(email, password);

  try {
    await client.connect();
    await openRequiredMailbox(client, folder);

    if (starred) {
      await client.messageFlagsAdd(
        uid,
        ["\\Flagged"],
        { uid: true }
      );
    } else {
      await client.messageFlagsRemove(
        uid,
        ["\\Flagged"],
        { uid: true }
      );
    }

    return {
      uid,
      folder,
      starred
    };
  } finally {
    await client.logout().catch(() => {});
  }
}

async function setEmailRead(email, password, uid, folder, read) {
  validateUid(uid);
  validateFolder(folder);
  if (typeof read !== "boolean") throw new Error("A valid read status is required.");
  const client = createImapClient(email, password);
  try {
    await client.connect();
    await openRequiredMailbox(client, folder);
    if (read) {
      await client.messageFlagsAdd(uid, ["\\Seen"], { uid: true });
    } else {
      await client.messageFlagsRemove(uid, ["\\Seen"], { uid: true });
    }
    return { uid, folder, read };
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// MOVE EMAIL BETWEEN FOLDERS
// =====================================

async function moveEmail(
  email,
  password,
  uid,
  sourceFolder,
  targetFolder
) {
  validateUid(uid);
  validateFolder(sourceFolder);
  validateFolder(targetFolder);

  if (sourceFolder === targetFolder) {
    throw new Error("The email is already in that folder.");
  }

  const client = createImapClient(email, password);

  try {
    await client.connect();

    const targetPath = await findMailbox(client, targetFolder);

    if (!targetPath) {
      throw new Error(
        `The ${targetFolder} folder could not be found.`
      );
    }

    await openRequiredMailbox(client, sourceFolder);

    const result = await client.messageMove(
      uid,
      targetPath,
      { uid: true }
    );

    if (result === false) {
      throw new Error("The mail server could not move this email.");
    }

    return {
      uid,
      sourceFolder,
      targetFolder,
      success: true
    };
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// DELETE EMAIL - MOVE TO TRASH
// =====================================

async function deleteEmail(email, password, uid, folder) {
  validateFolder(folder);

  if (folder === "trash") {
    throw new Error(
      "This email is already in Trash. Use permanent delete instead."
    );
  }

  return moveEmail(
    email,
    password,
    uid,
    folder,
    "trash"
  );
}

// =====================================
// MOVE SPAM TO INBOX
// =====================================

async function restoreSpam(email, password, uid) {
  return moveEmail(
    email,
    password,
    uid,
    "spam",
    "inbox"
  );
}

// =====================================
// RESTORE EMAIL FROM TRASH
// =====================================

async function restoreTrash(email, password, uid) {
  return moveEmail(
    email,
    password,
    uid,
    "trash",
    "inbox"
  );
}

// =====================================
// PERMANENTLY DELETE EMAIL
// =====================================

async function permanentlyDeleteEmail(email, password, uid) {
  validateUid(uid);

  const client = createImapClient(email, password);

  try {
    await client.connect();
    await openRequiredMailbox(client, "trash");

    const result = await client.messageDelete(
      uid,
      { uid: true }
    );

    if (result === false) {
      throw new Error("The mail server could not delete this email.");
    }

    return {
      uid,
      permanentlyDeleted: true
    };
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// HTML HELPERS
// =====================================

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function plainTextToHtml(text) {
  const safeText = escapeHtml(text);

  return `<div>${safeText.replace(/\r?\n/g, "<br>")}</div>`;
}

function cleanEmailHtml(html) {
  return sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      "img", "table", "thead", "tbody", "tfoot",
      "tr", "td", "th", "h1", "h2", "h3", "h4",
      "hr", "br", "span", "div", "center",
      "font", "col", "colgroup", "blockquote"
    ]),

    allowedAttributes: {
      a: ["href", "name", "target", "title"],
      img: ["src", "alt", "width", "height", "title"],
      table: ["width", "border", "cellpadding", "cellspacing"],
      td: ["width", "colspan", "rowspan", "align", "valign"],
      th: ["width", "colspan", "rowspan", "align", "valign"],
      div: ["style", "align"],
      span: ["style"],
      p: ["style", "align"],
      h1: ["style", "align"],
      h2: ["style", "align"],
      h3: ["style", "align"],
      h4: ["style", "align"],
      font: ["color", "size", "face"],
      "*": ["style"]
    },

    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,

    transformTags: {
      a: sanitizeHtml.simpleTransform("a", {
        target: "_blank",
        rel: "noopener noreferrer"
      })
    }
  });
}

// =====================================
// FETCH MESSAGE SOURCE
// =====================================

async function fetchMessageSource(client, uid) {
  let rawMessage = null;

  for await (const message of client.fetch(
    String(uid),
    { uid: true, source: true },
    { uid: true }
  )) {
    rawMessage = message;
    break;
  }

  return rawMessage?.source || null;
}

// =====================================
// GET COMPLETE EMAIL
// =====================================

async function getMessage(email, password, uid, folder = "inbox") {
  validateUid(uid);
  validateFolder(folder);

  const client = createImapClient(email, password);

  try {
    await client.connect();

    const mailboxPath = await findMailbox(client, folder);

    if (!mailboxPath) {
      return null;
    }

    await client.mailboxOpen(mailboxPath);

    const source = await fetchMessageSource(client, uid);

    if (!source) return null;

    const parsed = await simpleParser(source);

    let emailHtml = null;

    if (typeof parsed.html === "string" && parsed.html.trim()) {
      emailHtml = parsed.html;
    } else if (
      typeof parsed.textAsHtml === "string" &&
      parsed.textAsHtml.trim()
    ) {
      emailHtml = parsed.textAsHtml;
    } else if (parsed.text) {
      emailHtml = plainTextToHtml(parsed.text);
    }

    const safeHtml = emailHtml
      ? cleanEmailHtml(emailHtml)
      : null;

    if (folder !== "sent" && folder !== "drafts") {
      await client.messageFlagsAdd(
        uid,
        ["\\Seen"],
        { uid: true }
      );
    }

    return {
      uid,
      folder,
      subject: parsed.subject || "(No subject)",
      from: parsed.from?.text || "Unknown sender",
      to: parsed.to?.text || "",
      cc: parsed.cc?.text || "",
      bcc: parsed.bcc?.text || "",
      date: parsed.date ? parsed.date.toISOString() : null,
      text: parsed.text || "",
      html: safeHtml,

      attachments: (parsed.attachments || []).map((file, index) => ({
        index,
        filename: file.filename || `attachment-${index + 1}`,
        contentType: file.contentType || "application/octet-stream",
        size: file.size || 0
      }))
    };
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// DOWNLOAD EMAIL ATTACHMENT
// =====================================

async function getAttachment(
  email,
  password,
  uid,
  attachmentIndex,
  folder = "inbox"
) {
  validateUid(uid);
  validateFolder(folder);

  const client = createImapClient(email, password);

  try {
    await client.connect();

    const mailboxPath = await findMailbox(client, folder);

    if (!mailboxPath) {
      return null;
    }

    await client.mailboxOpen(mailboxPath);

    const source = await fetchMessageSource(client, uid);

    if (!source) return null;

    const parsed = await simpleParser(source);
    const attachments = parsed.attachments || [];

    if (
      attachmentIndex < 0 ||
      attachmentIndex >= attachments.length
    ) {
      return null;
    }

    const attachment = attachments[attachmentIndex];

    if (!attachment.content) return null;

    return {
      filename: attachment.filename ||
        `attachment-${attachmentIndex + 1}`,
      contentType: attachment.contentType ||
        "application/octet-stream",
      size: attachment.size || attachment.content.length,
      content: attachment.content
    };
  } finally {
    await client.logout().catch(() => {});
  }
}


// =====================================
// RETRIEVE ATTACHMENTS FROM AN EXISTING DRAFT
// =====================================

async function getDraftAttachmentFiles(email, password, draftUid) {
  if (!draftUid) return [];

  const uid = validateUid(draftUid);
  const client = createImapClient(email, password);

  try {
    await client.connect();

    const draftsPath = await findMailbox(client, "drafts");
    if (!draftsPath) {
      throw new Error("The Drafts folder could not be found in this mailbox.");
    }

    await client.mailboxOpen(draftsPath);
    const source = await fetchMessageSource(client, uid);

    if (!source) {
      throw new Error("The saved draft could not be found. Please refresh Drafts and try again.");
    }

    const parsed = await simpleParser(source);

    return (parsed.attachments || []).map((file, index) => ({
      filename: file.filename || `attachment-${index + 1}`,
      content: file.content,
      contentType: file.contentType || "application/octet-stream"
    }));
  } finally {
    await client.logout().catch(() => {});
  }
}

function combineDraftAttachments(savedAttachments, newlyUploadedAttachments) {
  // Keep saved files, but let a newly uploaded file with the same name replace
  // the older copy rather than creating two attachments with the same name.
  const byFilename = new Map();

  for (const file of savedAttachments || []) {
    const filename = file.filename || "attachment";
    byFilename.set(filename.toLowerCase(), {
      filename,
      content: file.content,
      contentType: file.contentType || "application/octet-stream"
    });
  }

  for (const file of newlyUploadedAttachments || []) {
    const filename = file.originalname || file.filename || "attachment";
    byFilename.set(filename.toLowerCase(), {
      filename,
      content: file.buffer || file.content,
      contentType: file.mimetype || file.contentType || "application/octet-stream"
    });
  }

  return Array.from(byFilename.values());
}

// =====================================
// SEND EMAIL AND SAVE COPY TO SENT
// =====================================

async function sendEmail(email, password, options) {
  // If this is an existing draft, recover its saved attachments from IMAP
  // before sending. Newly uploaded files with matching names replace the
  // saved versions; all other saved attachments are retained.
  const savedDraftAttachments = options.draftUid
    ? await getDraftAttachmentFiles(email, password, options.draftUid)
    : [];

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || "mail.pcnonline.ng",
    port: Number(process.env.SMTP_PORT || 465),
    secure: true,

    auth: {
      user: email,
      pass: password
    },

    tls: {
      minVersion: "TLSv1.2"
    },

    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 30000
  });

  const mailOptions = {
    from: email,
    to: options.to,
    cc: options.cc?.length ? options.cc : undefined,
    bcc: options.bcc?.length ? options.bcc : undefined,
    subject: options.subject || "(No subject)",
    text: options.text,

    attachments: combineDraftAttachments(
      savedDraftAttachments,
      options.attachments
    )
  };

  try {
    const composer = new MailComposer(mailOptions);
    const messageBuffer = await composer.compile().build();

    const result = await transporter.sendMail(mailOptions);

    let sentCopySaved = false;

    try {
      const client = createImapClient(email, password);

      try {
        await client.connect();

        const sentPath = await findSentMailbox(client);

        if (sentPath) {
          await client.append(
            sentPath,
            messageBuffer,
            ["\\Seen"]
          );

          sentCopySaved = true;
        } else {
          console.error("GO54 Sent mailbox was not identified.");
        }
      } finally {
        await client.logout().catch(() => {});
      }
    } catch (saveError) {
      console.error(
        "Email was sent, but saving the Sent copy failed:",
        saveError.message
      );
    }

    return {
      messageId: result.messageId,
      accepted: result.accepted,
      sentCopySaved
    };
  } finally {
    transporter.close();
  }
}

// =====================================
// SAVE / UPDATE DRAFT
// =====================================

async function saveDraft(email, password, options) {
  if (!options || typeof options !== "object") {
    throw new Error("Draft details are required.");
  }

  const to = options.to || "";
  const cc = options.cc || [];
  const bcc = options.bcc || [];
  const subject = options.subject || "";
  const text = options.text || "";

  // Recover attachments from the old draft before creating its replacement.
  const savedDraftAttachments = options.draftUid
    ? await getDraftAttachmentFiles(email, password, options.draftUid)
    : [];

  const mailOptions = {
    from: email,
    to,
    cc: cc.length ? cc : undefined,
    bcc: bcc.length ? bcc : undefined,
    subject,
    text,
    attachments: combineDraftAttachments(
      savedDraftAttachments,
      options.attachments
    )
  };

  const composer = new MailComposer(mailOptions);
  const messageBuffer = await composer.compile().build();

  const client = createImapClient(email, password);

  try {
    await client.connect();

    const draftsPath = await findMailbox(client, "drafts");

    if (!draftsPath) {
      throw new Error(
        "The Drafts folder could not be found in this mailbox."
      );
    }

    const appendResult = await client.append(
      draftsPath,
      messageBuffer,
      ["\\Draft"],
      new Date()
    );

    if (!appendResult || appendResult.uidValidity === undefined) {
      throw new Error("The draft could not be saved by the mail server.");
    }

    const appendedUid = appendResult.uid || null;

    // Save the replacement first; only then remove the previous draft.
    if (options.draftUid) {
      const oldUid = validateUid(options.draftUid);
      await client.mailboxOpen(draftsPath);

      try {
        await client.messageDelete(oldUid, { uid: true });
      } catch (deleteError) {
        console.error(
          "New draft saved, but the previous draft could not be removed:",
          deleteError.message
        );
      }
    }

    return {
      saved: true,
      uid: appendedUid,
      previousDraftReplaced: Boolean(options.draftUid)
    };
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// DELETE SAVED DRAFT
// =====================================

async function deleteDraft(email, password, uid) {
  validateUid(uid);

  const client = createImapClient(email, password);

  try {
    await client.connect();
    await openRequiredMailbox(client, "drafts");

    const result = await client.messageDelete(uid, { uid: true });

    if (result === false) {
      throw new Error("The mail server could not delete this draft.");
    }

    return {
      uid: Number(uid),
      deleted: true
    };
  } finally {
    await client.logout().catch(() => {});
  }
}

// =====================================
// EXPORT FUNCTIONS
// =====================================

module.exports = {
  verifyMailbox,
  getInbox,
  getSent,
  getMailboxFolders,
  getFolderEmails,
  getStarredEmails,
  searchEmails,
  setEmailStar,
  setEmailRead,
  moveEmail,
  deleteEmail,
  restoreSpam,
  restoreTrash,
  permanentlyDeleteEmail,
  getMessage,
  getAttachment,
  sendEmail,
  saveDraft,
  deleteDraft
};
