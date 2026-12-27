
"use strict";

require("dotenv").config();

const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const path = require("path");

const {
  verifyMailbox,
  getInbox,
  getSent,
  getMailboxFolders,
  getFolderEmails,
  searchEmails,
  getMessage,
  getAttachment,
  sendEmail,
  getStarredEmails,
  setEmailStar,
  setEmailRead,
  deleteEmail,
  restoreSpam,
  restoreTrash,
  permanentlyDeleteEmail,
  saveDraft,
  deleteDraft
} = require("./server/mailService");

const app = express();

if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

app.use(helmet());
app.use(express.json({ limit: "1mb" }));

// =====================================
// FRONTEND
// =====================================

app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// =====================================
// SESSION
// =====================================

app.use(session({
  name: "pcn_mail_session",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: 30 * 60 * 1000
  }
}));

// =====================================
// RATE LIMITERS
// =====================================

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false
});

const sendLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "You have reached the sending limit. Please try again later."
  }
});

// =====================================
// ATTACHMENT UPLOAD
// =====================================

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 5,
    fields: 10,
    parts: 20
  }
});

// =====================================
// HELPER FUNCTIONS
// =====================================

function requireMailbox(req, res) {
  if (!req.session.mailbox) {
    res.status(401).json({
      error: "Your session has expired. Please sign in again."
    });

    return null;
  }

  return req.session.mailbox;
}

function parseRecipients(value) {
  if (!value || typeof value !== "string") {
    return [];
  }

  return value
    .split(/[;,]/)
    .map(address => address.trim().toLowerCase())
    .filter(Boolean);
}

function validEmailAddress(address) {
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(address);
}

function validateRecipientList(recipients) {
  return recipients.every(validEmailAddress);
}

const SUPPORTED_FOLDERS = [
  "inbox",
  "sent",
  "drafts",
  "spam",
  "trash"
];

function getRequestedFolder(value, defaultFolder = "inbox") {
  const folder = String(value || defaultFolder).toLowerCase();

  return SUPPORTED_FOLDERS.includes(folder)
    ? folder
    : null;
}

function getBeforeCursor(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  const before = Number(value);

  if (!Number.isSafeInteger(before) || before < 1) {
    return undefined;
  }

  return before;
}

function validateUid(value) {
  const uid = Number(value);

  return Number.isSafeInteger(uid) && uid > 0
    ? uid
    : null;
}

// =====================================
// HEALTH CHECK
// =====================================

app.get("/api/health", (req, res) => {
  res.json({
    status: "success",
    message: "PCN Institutional Mail backend is running."
  });
});

// =====================================
// LOGIN
// =====================================

app.post("/api/login", loginLimiter, async (req, res) => {
  const { email, password } = req.body;

  if (
    typeof email !== "string" ||
    typeof password !== "string" ||
    !email.trim() ||
    !password
  ) {
    return res.status(400).json({
      error: "Please enter your institutional email and password."
    });
  }

  const cleanEmail = email.trim().toLowerCase();

  if (!/^[^@\s]+@pcnonline\.ng$/i.test(cleanEmail)) {
    return res.status(400).json({
      error: "Please use your @pcnonline.ng institutional email address."
    });
  }

  try {
    await verifyMailbox(cleanEmail, password);

    await new Promise((resolve, reject) => {
      req.session.regenerate(error => {
        if (error) reject(error);
        else resolve();
      });
    });

    req.session.mailbox = {
      email: cleanEmail,
      password
    };

    await new Promise((resolve, reject) => {
      req.session.save(error => {
        if (error) reject(error);
        else resolve();
      });
    });

    return res.json({
      status: "success",
      message: "Login successful.",
      email: cleanEmail
    });

  } catch (error) {
    console.error("GO54 login failed:", error.message);

    return res.status(401).json({
      error: "Unable to sign in. Please check your email and password."
    });
  }
});

// =====================================
// GET AVAILABLE MAILBOX FOLDERS
// =====================================

app.get("/api/folders", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  try {
    const folders = await getMailboxFolders(
      mailbox.email,
      mailbox.password
    );

    return res.json({
      status: "success",
      folders
    });

  } catch (error) {
    console.error("Mailbox folder discovery failed:", error.message);

    return res.status(502).json({
      error: "Unable to retrieve your mailbox folders."
    });
  }
});

// =====================================
// GET INBOX WITH PAGINATION
// =====================================

app.get("/api/inbox", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  try {
    const before = getBeforeCursor(req.query.before);

    if (before === undefined) {
      return res.status(400).json({
        error: "Invalid message page reference."
      });
    }

    const result = await getInbox(
      mailbox.email,
      mailbox.password,
      before,
      30
    );

    return res.json({
      status: "success",
      email: mailbox.email,
      messages: result.messages,
      hasMore: result.hasMore,
      nextBefore: result.nextBefore
    });

  } catch (error) {
    console.error("Inbox retrieval failed:", error.message);

    return res.status(502).json({
      error: "Unable to retrieve your inbox."
    });
  }
});

// =====================================
// GET SENT EMAILS WITH PAGINATION
// =====================================

app.get("/api/sent", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  try {
    const before = getBeforeCursor(req.query.before);

    if (before === undefined) {
      return res.status(400).json({
        error: "Invalid message page reference."
      });
    }

    const result = await getSent(
      mailbox.email,
      mailbox.password,
      before,
      30
    );

    return res.json({
      status: "success",
      email: mailbox.email,
      messages: result.messages,
      hasMore: result.hasMore,
      nextBefore: result.nextBefore
    });

  } catch (error) {
    console.error("Sent mailbox retrieval failed:", error.message);

    return res.status(502).json({
      error: "Unable to retrieve your sent messages. Please check your mail server's Sent folder configuration."
    });
  }
});

// =====================================
// GET OTHER MAILBOX FOLDERS
// =====================================

app.get("/api/folder/:folder", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  const folder = getRequestedFolder(req.params.folder);

  if (!folder || folder === "inbox" || folder === "sent") {
    return res.status(400).json({
      error: "Please select a supported additional mailbox folder."
    });
  }

  try {
    const before = getBeforeCursor(req.query.before);

    if (before === undefined) {
      return res.status(400).json({
        error: "Invalid message page reference."
      });
    }

    const result = await getFolderEmails(
      mailbox.email,
      mailbox.password,
      folder,
      before,
      30
    );

    return res.json({
      status: "success",
      email: mailbox.email,
      folder,
      messages: result.messages,
      hasMore: result.hasMore,
      nextBefore: result.nextBefore
    });

  } catch (error) {
    console.error(`${folder} folder retrieval failed:`, error.message);

    return res.status(502).json({
      error: `Unable to retrieve your ${folder} messages.`
    });
  }
});

// =====================================
// SEARCH EMAILS
// =====================================

app.get("/api/search", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  const query = typeof req.query.q === "string"
    ? req.query.q.trim()
    : "";

  const folder = getRequestedFolder(req.query.folder);
  const before = getBeforeCursor(req.query.before);

  if (!query) {
    return res.status(400).json({
      error: "Please enter something to search for."
    });
  }

  if (query.length > 200) {
    return res.status(400).json({
      error: "Search text must be 200 characters or fewer."
    });
  }

  if (!folder) {
    return res.status(400).json({
      error: "Unsupported mailbox folder."
    });
  }

  if (before === undefined) {
    return res.status(400).json({
      error: "Invalid search page reference."
    });
  }

  try {
    const result = await searchEmails(
      mailbox.email,
      mailbox.password,
      query,
      folder,
      before,
      30
    );

    return res.json({
      status: "success",
      email: mailbox.email,
      query,
      folder,
      messages: result.messages,
      hasMore: result.hasMore,
      nextBefore: result.nextBefore
    });

  } catch (error) {
    console.error("Email search failed:", error.message);

    return res.status(502).json({
      error: "Unable to search this mailbox. Please try again."
    });
  }
});

// =====================================
// GET FULL EMAIL
// =====================================

app.get("/api/message/:uid", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  const uid = validateUid(req.params.uid);
  const folder = getRequestedFolder(req.query.folder);

  if (!uid) {
    return res.status(400).json({
      error: "Invalid message reference."
    });
  }

  if (!folder) {
    return res.status(400).json({
      error: "Unsupported mailbox folder."
    });
  }

  try {
    const message = await getMessage(
      mailbox.email,
      mailbox.password,
      uid,
      folder
    );

    if (!message) {
      return res.status(404).json({
        error: "This message could not be found."
      });
    }

    return res.json({
      status: "success",
      message
    });

  } catch (error) {
    console.error("Message retrieval failed:", error.message);

    return res.status(502).json({
      error: "Unable to open this email."
    });
  }
});

// =====================================
// DOWNLOAD EMAIL ATTACHMENT
// =====================================

app.get(
  "/api/message/:uid/attachment/:index",
  async (req, res) => {
    const mailbox = requireMailbox(req, res);
    if (!mailbox) return;

    const uid = validateUid(req.params.uid);
    const index = Number(req.params.index);
    const folder = getRequestedFolder(req.query.folder);

    if (
      !uid ||
      !Number.isSafeInteger(index) ||
      index < 0
    ) {
      return res.status(400).json({
        error: "Invalid attachment reference."
      });
    }

    if (!folder) {
      return res.status(400).json({
        error: "Unsupported mailbox folder."
      });
    }

    try {
      const attachment = await getAttachment(
        mailbox.email,
        mailbox.password,
        uid,
        index,
        folder
      );

      if (!attachment) {
        return res.status(404).json({
          error: "Attachment not found."
        });
      }

      const filename = attachment.filename
        .replace(/[\r\n"]/g, "_")
        .replace(/[\\/]/g, "_");

      const encodedFilename = encodeURIComponent(filename);

      res.setHeader("Content-Type", "application/octet-stream");

      res.setHeader(
        "Content-Disposition",
        `attachment; filename="attachment"; filename*=UTF-8''${encodedFilename}`
      );

      res.setHeader(
        "Content-Length",
        attachment.content.length
      );

      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");

      return res.send(attachment.content);

    } catch (error) {
      console.error("Attachment download failed:", error.message);

      return res.status(502).json({
        error: "Unable to download this attachment."
      });
    }
  }
);

// =====================================
// SEND EMAIL
// =====================================

app.post(
  "/api/send",
  sendLimiter,
  (req, res, next) => {
    const mailbox = requireMailbox(req, res);
    if (!mailbox) return;

    next();
  },
  upload.array("attachments", 5),
  async (req, res) => {
    const mailbox = req.session.mailbox;

    try {
      const to = parseRecipients(req.body.to);
      const cc = parseRecipients(req.body.cc);
      const bcc = parseRecipients(req.body.bcc);

      const subject = String(req.body.subject || "").trim();
      const text = String(req.body.message || "");

      const draftUid = req.body.draftUid
        ? validateUid(req.body.draftUid)
        : null;

      if (req.body.draftUid && !draftUid) {
        return res.status(400).json({
          error: "Invalid draft reference."
        });
      }

      if (to.length === 0) {
        return res.status(400).json({
          error: "Please enter at least one recipient."
        });
      }

      const allRecipients = [...to, ...cc, ...bcc];

      if (!validateRecipientList(allRecipients)) {
        return res.status(400).json({
          error: "One or more recipient email addresses are invalid."
        });
      }

      if (allRecipients.length > 50) {
        return res.status(400).json({
          error: "You can send to a maximum of 50 recipients."
        });
      }

      if (subject.length > 200) {
        return res.status(400).json({
          error: "The subject cannot exceed 200 characters."
        });
      }

      if (!text.trim()) {
        return res.status(400).json({
          error: "Please write your email message."
        });
      }

      if (text.length > 100000) {
        return res.status(400).json({
          error: "Your message is too long."
        });
      }

      const attachments = req.files || [];

      const totalAttachmentSize = attachments.reduce(
        (total, file) => total + file.size,
        0
      );

      if (totalAttachmentSize > 20 * 1024 * 1024) {
        return res.status(400).json({
          error: "The combined attachment size cannot exceed 20 MB."
        });
      }

      const result = await sendEmail(
        mailbox.email,
        mailbox.password,
        {
          to,
          cc,
          bcc,
          subject,
          text,
          attachments,
          draftUid
        }
      );

      let draftDeleted = null;

      // Remove a saved draft only after the mail server confirms sending.
      // If draft deletion fails, keep the successful send successful and
      // leave the draft in Drafts rather than risking loss of the email.
      if (draftUid) {
        try {
          await deleteDraft(
            mailbox.email,
            mailbox.password,
            draftUid
          );

          draftDeleted = true;

        } catch (draftError) {
          draftDeleted = false;

          console.error(
            "Email was sent, but the original draft could not be deleted:",
            draftError.message
          );
        }
      }

      let responseMessage = result.sentCopySaved
        ? "Your email has been sent and saved in Sent."
        : "Your email has been sent, but the Sent copy could not be saved.";

      if (draftDeleted === true) {
        responseMessage += " The saved draft was removed.";
      } else if (draftDeleted === false) {
        responseMessage += " The original draft could not be removed and remains in Drafts.";
      }

      return res.json({
        status: "success",
        message: responseMessage,
        messageId: result.messageId,
        sentCopySaved: result.sentCopySaved,
        draftDeleted
      });

    } catch (error) {
      console.error("Email sending failed:", error.message);

      return res.status(502).json({
        error: "Your email could not be sent. Please check your connection and try again."
      });
    }
  }
);

// =====================================
// SAVE OR UPDATE DRAFT
// =====================================

app.post(
  "/api/drafts",
  (req, res, next) => {
    const mailbox = requireMailbox(req, res);
    if (!mailbox) return;

    next();
  },
  upload.array("attachments", 5),
  async (req, res) => {
    const mailbox = req.session.mailbox;

    try {
      const to = parseRecipients(req.body.to);
      const cc = parseRecipients(req.body.cc);
      const bcc = parseRecipients(req.body.bcc);

      const subject = String(req.body.subject || "").trim();
      const text = String(req.body.message || "");

      const draftUid = req.body.draftUid
        ? validateUid(req.body.draftUid)
        : null;

      if (req.body.draftUid && !draftUid) {
        return res.status(400).json({
          error: "Invalid draft reference."
        });
      }

      const allRecipients = [...to, ...cc, ...bcc];

      if (!validateRecipientList(allRecipients)) {
        return res.status(400).json({
          error: "One or more recipient email addresses are invalid."
        });
      }

      if (allRecipients.length > 50) {
        return res.status(400).json({
          error: "You can save a draft with a maximum of 50 recipients."
        });
      }

      if (subject.length > 200) {
        return res.status(400).json({
          error: "The subject cannot exceed 200 characters."
        });
      }

      if (text.length > 100000) {
        return res.status(400).json({
          error: "Your message is too long."
        });
      }

      const attachments = req.files || [];

      const totalAttachmentSize = attachments.reduce(
        (total, file) => total + file.size,
        0
      );

      if (totalAttachmentSize > 20 * 1024 * 1024) {
        return res.status(400).json({
          error: "The combined attachment size cannot exceed 20 MB."
        });
      }

      const result = await saveDraft(
        mailbox.email,
        mailbox.password,
        {
          to,
          cc,
          bcc,
          subject,
          text,
          attachments,
          draftUid
        }
      );

      return res.json({
        status: "success",
        message: draftUid
          ? "Your draft has been updated."
          : "Your draft has been saved.",
        uid: result.uid,
        previousDraftReplaced: result.previousDraftReplaced
      });

    } catch (error) {
      console.error("Draft saving failed:", error.message);

      return res.status(502).json({
        error: "Your draft could not be saved. Please try again."
      });
    }
  }
);

// =====================================
// DELETE SAVED DRAFT
// =====================================

app.delete("/api/drafts/:uid", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  const uid = validateUid(req.params.uid);

  if (!uid) {
    return res.status(400).json({
      error: "Invalid draft reference."
    });
  }

  try {
    await deleteDraft(
      mailbox.email,
      mailbox.password,
      uid
    );

    return res.json({
      status: "success",
      message: "Draft deleted."
    });

  } catch (error) {
    console.error("Draft deletion failed:", error.message);

    return res.status(502).json({
      error: "Unable to delete this draft."
    });
  }
});

// =====================================
// GET STARRED EMAILS
// =====================================

app.get("/api/starred", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  try {
    const before = getBeforeCursor(req.query.before);

    if (before === undefined) {
      return res.status(400).json({
        error: "Invalid message page reference."
      });
    }

    const result = await getStarredEmails(
      mailbox.email,
      mailbox.password,
      before,
      30
    );

    return res.json({
      status: "success",
      email: mailbox.email,
      messages: result.messages,
      hasMore: result.hasMore,
      nextBefore: result.nextBefore
    });

  } catch (error) {
    console.error("Starred email retrieval failed:", error.message);

    return res.status(502).json({
      error: "Unable to retrieve your starred messages."
    });
  }
});

// =====================================
// MARK EMAIL AS READ OR UNREAD
// =====================================

app.post("/api/message/:uid/read-status", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;
  const uid = validateUid(req.params.uid);
  const folder = getRequestedFolder(req.body?.folder);
  const read = req.body?.read;
  if (!uid || !folder || typeof read !== "boolean") {
    return res.status(400).json({ error: "Invalid message reference or read status." });
  }
  try {
    await setEmailRead(mailbox.email, mailbox.password, uid, folder, read);
    return res.json({ status: "success", read });
  } catch (error) {
    console.error("Email read-status update failed:", error.message);
    return res.status(502).json({ error: "Unable to update this email's read status." });
  }
});

// =====================================
// STAR OR UNSTAR AN EMAIL
// =====================================

app.post("/api/message/:uid/star", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  const uid = validateUid(req.params.uid);
  const folder = getRequestedFolder(req.body?.folder);
  const starred = req.body?.starred;

  if (!uid) {
    return res.status(400).json({
      error: "Invalid message reference."
    });
  }

  if (!folder || typeof starred !== "boolean") {
    return res.status(400).json({
      error: "Please provide a supported folder and star status."
    });
  }

  try {
    await setEmailStar(
      mailbox.email,
      mailbox.password,
      uid,
      folder,
      starred
    );

    return res.json({
      status: "success",
      starred,
      message: starred
        ? "Email added to Starred."
        : "Email removed from Starred."
    });

  } catch (error) {
    console.error("Email star update failed:", error.message);

    return res.status(502).json({
      error: "Unable to update this email's starred status."
    });
  }
});

// =====================================
// MOVE EMAIL TO TRASH
// =====================================

app.post("/api/message/:uid/delete", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  const uid = validateUid(req.params.uid);
  const folder = getRequestedFolder(req.body?.folder);

  if (!uid || !folder) {
    return res.status(400).json({
      error: "Invalid message reference or folder."
    });
  }

  if (folder === "trash") {
    return res.status(400).json({
      error: "This email is already in Trash."
    });
  }

  try {
    await deleteEmail(
      mailbox.email,
      mailbox.password,
      uid,
      folder
    );

    return res.json({
      status: "success",
      message: "Email moved to Trash."
    });

  } catch (error) {
    console.error("Email deletion failed:", error.message);

    return res.status(502).json({
      error: "Unable to move this email to Trash."
    });
  }
});

// =====================================
// RESTORE EMAIL FROM SPAM
// =====================================

app.post("/api/message/:uid/restore-spam", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  const uid = validateUid(req.params.uid);

  if (!uid) {
    return res.status(400).json({
      error: "Invalid message reference."
    });
  }

  try {
    await restoreSpam(
      mailbox.email,
      mailbox.password,
      uid
    );

    return res.json({
      status: "success",
      message: "Email restored to Inbox."
    });

  } catch (error) {
    console.error("Spam email restoration failed:", error.message);

    return res.status(502).json({
      error: "Unable to restore this email from Spam."
    });
  }
});

// =====================================
// RESTORE EMAIL FROM TRASH
// =====================================

app.post("/api/message/:uid/restore-trash", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  const uid = validateUid(req.params.uid);

  if (!uid) {
    return res.status(400).json({
      error: "Invalid message reference."
    });
  }

  try {
    await restoreTrash(
      mailbox.email,
      mailbox.password,
      uid
    );

    return res.json({
      status: "success",
      message: "Email restored to Inbox."
    });

  } catch (error) {
    console.error("Trash email restoration failed:", error.message);

    return res.status(502).json({
      error: "Unable to restore this email from Trash."
    });
  }
});

// =====================================
// PERMANENTLY DELETE EMAIL FROM TRASH
// =====================================

app.delete("/api/message/:uid/permanent", async (req, res) => {
  const mailbox = requireMailbox(req, res);
  if (!mailbox) return;

  const uid = validateUid(req.params.uid);

  if (!uid) {
    return res.status(400).json({
      error: "Invalid message reference."
    });
  }

  try {
    await permanentlyDeleteEmail(
      mailbox.email,
      mailbox.password,
      uid
    );

    return res.json({
      status: "success",
      message: "Email permanently deleted."
    });

  } catch (error) {
    console.error("Permanent email deletion failed:", error.message);

    return res.status(502).json({
      error: "Unable to permanently delete this email."
    });
  }
});

// =====================================
// LOGOUT
// =====================================

app.post("/api/logout", (req, res) => {
  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({
        error: "Unable to sign out."
      });
    }

    res.clearCookie("pcn_mail_session");

    return res.json({
      status: "success",
      message: "You have signed out."
    });
  });
});

// =====================================
// ERROR HANDLING
// =====================================

app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        error: "Each attachment must be 10 MB or smaller."
      });
    }

    if (error.code === "LIMIT_FILE_COUNT") {
      return res.status(400).json({
        error: "You can attach a maximum of 5 files."
      });
    }

    return res.status(400).json({
      error: "There was a problem with your attachments."
    });
  }

  console.error("Unexpected server error:", error.message);

  return res.status(500).json({
    error: "An unexpected server error occurred."
  });
});

// =====================================
// START SERVER
// =====================================

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`PCN Institutional Mail running on port ${PORT}`);
});
