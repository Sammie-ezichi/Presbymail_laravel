
import { useState, useEffect, useRef } from 'react';

function formatDate(value) {
  if (!value) return '';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return '';

  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      Accept: 'application/json',
      'X-CSRF-TOKEN': document.querySelector('meta[name="csrf-token"]')?.content || '',
      ...(options.body instanceof FormData
        ? {}
        : { 'Content-Type': 'application/json' }),
      ...(options.headers || {})
    }
  });

  const csrfToken = response.headers.get('X-CSRF-TOKEN');
  if (csrfToken) document.querySelector('meta[name="csrf-token"]')?.setAttribute('content', csrfToken);
  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(result.error || 'Something went wrong.');
  }

  return result;
}

const bulkButtonStyle = { border: '1px solid #cbd5e1', borderRadius: '7px', padding: '7px 10px', background: '#fff', color: '#17477f', cursor: 'pointer', fontSize: '12px', fontWeight: 600 };

const folders = [
  { id: 'inbox', label: 'Inbox', icon: '📥' },
  { id: 'starred', label: 'Starred', icon: '★' },
  { id: 'sent', label: 'Sent', icon: '✉' },
  { id: 'drafts', label: 'Drafts', icon: '📝' },
  { id: 'trash', label: 'Trash', icon: '🗑' }
];

export default function App() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [user, setUser] = useState(null);

  const [messages, setMessages] = useState([]);
  const [nextBefore, setNextBefore] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [currentFolder, setCurrentFolder] = useState('inbox');
  const [searchTerm, setSearchTerm] = useState('');
  const [activeSearch, setActiveSearch] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notificationPermission, setNotificationPermission] = useState(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );
  const knownInboxIds = useRef(null);

  const [selectedMessage, setSelectedMessage] = useState(null);
  const [openingMessage, setOpeningMessage] = useState(false);
  const [readerError, setReaderError] = useState('');

  const [starLoading, setStarLoading] = useState([]);
  const [starError, setStarError] = useState('');
  const [selectedBulkIds, setSelectedBulkIds] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false);

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [composeOpen, setComposeOpen] = useState(false);
  const [composeTo, setComposeTo] = useState('');
  const [composeCc, setComposeCc] = useState('');
  const [composeBcc, setComposeBcc] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [composeMessage, setComposeMessage] = useState('');
  const [composeAttachments, setComposeAttachments] = useState([]);
  const [sending, setSending] = useState(false);
  const [composeError, setComposeError] = useState('');
  const [composeNotice, setComposeNotice] = useState('');
  const [currentDraftUid, setCurrentDraftUid] = useState(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [savedDraftAttachments, setSavedDraftAttachments] = useState([]);

  useEffect(() => {
    if (!user) {
      knownInboxIds.current = null;
      setUnreadCount(0);
      return undefined;
    }

    let active = true;
    const checkInbox = async () => {
      try {
        const result = await apiRequest('/api/inbox');
        if (!active) return;
        const inboxMessages = result.messages || [];
        const currentIds = new Set(inboxMessages.map(message => String(message.uid)));
        setUnreadCount(inboxMessages.filter(message => message.unread).length);

        if (knownInboxIds.current === null) {
          knownInboxIds.current = currentIds;
          return;
        }

        const newMessages = inboxMessages.filter(message => !knownInboxIds.current.has(String(message.uid)));
        knownInboxIds.current = currentIds;

        if (newMessages.length > 0) {
          if (currentFolder === 'inbox' && !activeSearch) {
            setMessages(previous => {
              const existing = new Set(previous.map(message => String(message.id)));
              const additions = mapMessages(newMessages, 'inbox').filter(message => !existing.has(String(message.id)));
              return [...additions, ...previous];
            });
          }
          if ('Notification' in window && Notification.permission === 'granted') {
            new Notification('New email received', {
              body: newMessages.length === 1
                ? (newMessages[0].subject || 'You have a new message')
                : `You have ${newMessages.length} new messages.`,
              icon: '/presbymail-logo.png'
            });
          }
        }
      } catch (error) {
        // Background checks stay quiet; foreground folder loading handles errors.
      }
    };

    checkInbox();
    const timer = window.setInterval(checkInbox, 60000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [user, currentFolder, activeSearch]);

  async function enableNotifications() {
    if (!('Notification' in window)) {
      setNotificationPermission('unsupported');
      return;
    }
    const permission = await Notification.requestPermission();
    setNotificationPermission(permission);
  }

  function mapMessages(items, folder) {
    return (items || []).map(message => ({
      id: message.uid,
      folder: message.folder || folder,
      sender: message.fromName || message.from || 'Unknown sender',
      address: message.from || '',
      recipient: message.to || '',
      subject: message.subject || '(No subject)',
      date: formatDate(message.date),
      unread: Boolean(message.unread),
      starred: Boolean(message.starred)
    }));
  }

  async function fetchFolder(folder, before = null) {
    if (before === null) {
      setLoading(true);
      setError('');
    } else {
      setLoadingMore(true);
    }

    try {
      const params = new URLSearchParams();

      if (before !== null) {
        params.set('before', String(before));
      }

      let endpoint = '/api/inbox';

      if (folder === 'starred') {
        endpoint = '/api/starred';
      } else if (folder === 'sent') {
        endpoint = '/api/sent';
      } else if (folder === 'drafts' || folder === 'trash') {
        endpoint = `/api/folder/${folder}`;
      }

      const query = params.toString();

      const result = await apiRequest(
        `${endpoint}${query ? `?${query}` : ''}`
      );

      const newMessages = mapMessages(result.messages, folder);

      if (before !== null) {
        setMessages(previous => {
          const existingIds = new Set(
            previous.map(message =>
              `${message.folder}:${message.id}`
            )
          );

          return [
            ...previous,
            ...newMessages.filter(
              message =>
                !existingIds.has(`${message.folder}:${message.id}`)
            )
          ];
        });
      } else {
        setMessages(newMessages);
      }

      setNextBefore(result.nextBefore ?? null);
      setHasMore(Boolean(result.hasMore));

    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  async function searchFolder(query, before = null) {
    const trimmedQuery = query.trim();

    if (!trimmedQuery) {
      setActiveSearch('');
      await fetchFolder(currentFolder);
      return;
    }

    setSearchLoading(true);
    setError('');

    try {
      const params = new URLSearchParams({
        q: trimmedQuery,
        folder: currentFolder
      });

      if (before !== null) {
        params.set('before', String(before));
      }

      const result = await apiRequest(`/api/search?${params.toString()}`);
      const foundMessages = mapMessages(result.messages, currentFolder);

      if (before !== null) {
        setMessages(previous => {
          const existingIds = new Set(
            previous.map(message => `${message.folder}:${message.id}`)
          );

          return [
            ...previous,
            ...foundMessages.filter(
              message => !existingIds.has(`${message.folder}:${message.id}`)
            )
          ];
        });
      } else {
        setMessages(foundMessages);
      }

      setActiveSearch(trimmedQuery);
      setNextBefore(result.nextBefore ?? null);
      setHasMore(Boolean(result.hasMore));
    } catch (err) {
      setError(err.message);
    } finally {
      setSearchLoading(false);
    }
  }

  function clearMailboxSearch() {
    setSearchTerm('');
    setActiveSearch('');
    setNextBefore(null);
    setHasMore(false);
    fetchFolder(currentFolder);
  }

  async function changeFolder(folder) {
    setSearchTerm('');
    setActiveSearch('');
    setCurrentFolder(folder);
    setSelectedMessage(null);
    setSelectedBulkIds([]);
    setReaderError('');
    setStarError('');
    setMessages([]);
    setNextBefore(null);
    setHasMore(false);
    setMobileMenuOpen(false);

    await fetchFolder(folder);
  }

  function bulkKey(message) {
    return `${message.folder || currentFolder}:${message.id}`;
  }

  function toggleBulkSelection(message) {
    const key = bulkKey(message);
    setSelectedBulkIds(previous => previous.includes(key)
      ? previous.filter(item => item !== key)
      : [...previous, key]);
  }

  function toggleSelectAllVisible() {
    const eligible = messages.filter(message => currentFolder !== 'drafts');
    const keys = eligible.map(bulkKey);
    const allSelected = keys.length > 0 && keys.every(key => selectedBulkIds.includes(key));
    setSelectedBulkIds(previous => allSelected
      ? previous.filter(key => !keys.includes(key))
      : [...new Set([...previous, ...keys])]);
  }

  async function runBulkAction(action) {
    const chosen = messages.filter(message => selectedBulkIds.includes(bulkKey(message)));
    if (!chosen.length || bulkBusy) return;
    if (action === 'trash' && !window.confirm(`Move ${chosen.length} selected email(s) to Trash?`)) return;
    setBulkBusy(true);
    setStarError('');
    const failures = [];
    for (const message of chosen) {
      const folder = message.folder || currentFolder;
      try {
        if (action === 'trash') {
          await apiRequest(`/api/message/${encodeURIComponent(message.id)}/delete`, {
            method: 'POST', body: JSON.stringify({ folder })
          });
        } else if (action === 'star' || action === 'unstar') {
          await apiRequest(`/api/message/${encodeURIComponent(message.id)}/star`, {
            method: 'POST', body: JSON.stringify({ folder, starred: action === 'star' })
          });
        } else {
          await apiRequest(`/api/message/${encodeURIComponent(message.id)}/read-status`, {
            method: 'POST', body: JSON.stringify({ folder, read: action === 'read' })
          });
        }
      } catch (err) { failures.push(`${message.subject || message.id}: ${err.message}`); }
    }
    if (action === 'trash') {
      setMessages(previous => previous.filter(message => !chosen.some(item => bulkKey(item) === bulkKey(message))));
    } else if (action === 'star' || action === 'unstar') {
      setMessages(previous => action === 'unstar' && currentFolder === 'starred'
        ? previous.filter(message => !chosen.some(item => bulkKey(item) === bulkKey(message)))
        : previous.map(message => chosen.some(item => bulkKey(item) === bulkKey(message)) ? { ...message, starred: action === 'star' } : message));
    } else {
      setMessages(previous => previous.map(message => chosen.some(item => bulkKey(item) === bulkKey(message)) ? { ...message, unread: action === 'unread' } : message));
      if (currentFolder === 'inbox') setUnreadCount(previous => Math.max(0, previous + chosen.reduce((n, message) => n + (action === 'unread' ? (message.unread ? 0 : 1) : (message.unread ? -1 : 0)), 0)));
    }
    setSelectedBulkIds([]);
    if (failures.length) setStarError(`${failures.length} item(s) could not be updated. ${failures[0]}`);
    setBulkBusy(false);
  }

  async function toggleStar(message) {
    const id = String(message.id);
    const folder = message.folder || 'inbox';
    const loadingKey = `${folder}:${id}`;

    if (starLoading.includes(loadingKey)) return;

    const newStarStatus = !message.starred;

    setStarError('');
    setStarLoading(previous => [...previous, loadingKey]);

    try {
      await apiRequest(
        `/api/message/${encodeURIComponent(message.id)}/star`,
        {
          method: 'POST',
          body: JSON.stringify({
            folder,
            starred: newStarStatus
          })
        }
      );

      if (currentFolder === 'starred' && !newStarStatus) {
        setMessages(previous =>
          previous.filter(
            item =>
              !(String(item.id) === id && item.folder === folder)
          )
        );
      } else {
        setMessages(previous =>
          previous.map(item =>
            String(item.id) === id && item.folder === folder
              ? { ...item, starred: newStarStatus }
              : item
          )
        );
      }

      if (
        selectedMessage &&
        String(selectedMessage.uid) === id &&
        selectedMessage.folder === folder
      ) {
        setSelectedMessage(previous => ({
          ...previous,
          starred: newStarStatus
        }));
      }

    } catch (err) {
      setStarError(err.message);
    } finally {
      setStarLoading(previous =>
        previous.filter(item => item !== loadingKey)
      );
    }
  }

  async function openMessage(message) {
    if (message.folder === 'drafts') {
      setComposeError('');
      setComposeNotice('');
      setOpeningMessage(true);
      try {
        const result = await apiRequest(
          `/api/message/${encodeURIComponent(message.id)}?folder=drafts`
        );
        const draft = result.message;
        setCurrentDraftUid(String(draft.uid));
        setComposeTo(draft.to || '');
        setComposeCc(draft.cc || '');
        setComposeBcc(draft.bcc || '');
        setComposeSubject(draft.subject || '');
        setComposeMessage(draft.text || '');
        setComposeAttachments([]);
        setSavedDraftAttachments(draft.attachments || []);
        setComposeOpen(true);
        setMobileMenuOpen(false);
      } catch (err) {
        setReaderError(err.message);
      } finally {
        setOpeningMessage(false);
      }
      return;
    }

    setOpeningMessage(true);
    setReaderError('');
    setSelectedMessage(null);

    const folder = message.folder || 'inbox';

    try {
      const result = await apiRequest(
        `/api/message/${encodeURIComponent(message.id)}?folder=${encodeURIComponent(folder)}`
      );

      setSelectedMessage({
        ...result.message,
        folder,
        starred: message.starred
      });

      if (folder !== 'sent') {
        setMessages(previous =>
          previous.map(item =>
            String(item.id) === String(message.id) &&
            item.folder === folder
              ? { ...item, unread: false }
              : item
          )
        );
      }

    } catch (err) {
      setReaderError(err.message);
    } finally {
      setOpeningMessage(false);
    }
  }

  function backToFolder() {
    setSelectedMessage(null);
    setReaderError('');
  }

  async function moveSelectedToTrash() {
    if (!selectedMessage) return;
    const folder = selectedMessage.folder || 'inbox';
    try {
      await apiRequest(`/api/message/${encodeURIComponent(selectedMessage.uid)}/delete`, {
        method: 'POST',
        body: JSON.stringify({ folder })
      });
      setSelectedMessage(null);
      setReaderError('');
      await fetchFolder(currentFolder);
      setComposeNotice('Email moved to Trash.');
    } catch (err) {
      setReaderError(err.message);
    }
  }

  async function restoreSelectedFromTrash() {
    if (!selectedMessage) return;
    try {
      await apiRequest(`/api/message/${encodeURIComponent(selectedMessage.uid)}/restore-trash`, {
        method: 'POST',
        body: JSON.stringify({})
      });
      setSelectedMessage(null);
      setReaderError('');
      await fetchFolder('trash');
      setComposeNotice('Email restored to Inbox.');
    } catch (err) {
      setReaderError(err.message);
    }
  }

  async function permanentlyDeleteSelected() {
    if (!selectedMessage) return;
    const confirmed = window.confirm('Permanently delete this email? This action cannot be undone.');
    if (!confirmed) return;
    try {
      await apiRequest(`/api/message/${encodeURIComponent(selectedMessage.uid)}/permanent`, {
        method: 'DELETE'
      });
      setSelectedMessage(null);
      setReaderError('');
      await fetchFolder('trash');
      setComposeNotice('Email permanently deleted.');
    } catch (err) {
      setReaderError(err.message);
    }
  }

  async function handleLogin(event) {
    event.preventDefault();
    setError('');
    setLoading(true);

    try {
      const result = await apiRequest('/api/login', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim(),
          password
        })
      });

      if (!result.email) {
        throw new Error('Login response was incomplete.');
      }

      setUser(result.email);
      setPassword('');
      setCurrentFolder('inbox');

      await fetchFolder('inbox');

    } catch (err) {
      setError(err.message);
      setLoading(false);
    }
  }

  function resetCompose() {
    setCurrentDraftUid(null);
    setComposeTo('');
    setComposeCc('');
    setComposeBcc('');
    setComposeSubject('');
    setComposeMessage('');
    setComposeAttachments([]);
    setSavedDraftAttachments([]);
    setComposeError('');
  }

  async function handleSendEmail(event) {
    event.preventDefault();
    setComposeError('');

    setComposeNotice('');

    if (!composeTo.trim()) {
      setComposeError('Please enter at least one recipient.');
      return;
    }

    if (!composeMessage.trim()) {
      setComposeError('Please write your email message.');
      return;
    }

    const formData = new FormData();
    formData.append('to', composeTo);
    formData.append('cc', composeCc);
    formData.append('bcc', composeBcc);
    formData.append('subject', composeSubject);
    formData.append('message', composeMessage);
    if (currentDraftUid) formData.append('draftUid', currentDraftUid);

    for (const file of composeAttachments) {
      formData.append('attachments[]', file);
    }

    setSending(true);

    try {
      const result = await apiRequest('/api/send', {
        method: 'POST',
        body: formData
      });

      setComposeNotice(result.message || 'Your email has been sent.');
      resetCompose();
      setComposeOpen(false);

      if (currentFolder === 'sent') {
        await fetchFolder('sent');
      }
    } catch (err) {
      setComposeError(err.message);
    } finally {
      setSending(false);
    }
  }

  async function handleSaveDraft() {
    setComposeError('');

    setComposeNotice('');

    const formData = new FormData();
    formData.append('to', composeTo);
    formData.append('cc', composeCc);
    formData.append('bcc', composeBcc);
    formData.append('subject', composeSubject);
    formData.append('message', composeMessage);
    if (currentDraftUid) formData.append('draftUid', currentDraftUid);

    for (const file of composeAttachments) {
      formData.append('attachments[]', file);
    }

    setSavingDraft(true);

    try {
      const result = await apiRequest('/api/drafts', {
        method: 'POST',
        body: formData
      });

      setComposeNotice(result.message || 'Your draft has been saved.');
      setCurrentDraftUid(result.uid ? String(result.uid) : currentDraftUid);
      setComposeOpen(false);
      resetCompose();

      if (currentFolder === 'drafts') {
        await fetchFolder('drafts');
      }
    } catch (err) {
      setComposeError(err.message);
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleLogout() {
    try {
      await apiRequest('/api/logout', {
        method: 'POST',
        body: JSON.stringify({})
      });
    } catch (err) {
      console.error('Logout error:', err.message);
    } finally {
      setUser(null);
      setEmail('');
      setPassword('');
      setMessages([]);
      setNextBefore(null);
      setHasMore(false);
      setCurrentFolder('inbox');
      setSelectedMessage(null);
      setReaderError('');
      setStarError('');
      setStarLoading([]);
      setError('');
      setLoading(false);
      setMobileMenuOpen(false);
      resetCompose();
      setComposeOpen(false);
    }
  }

  const folderTitle = {
    inbox: 'Inbox',
    starred: 'Starred',
    sent: 'Sent',
    drafts: 'Drafts',
    trash: 'Trash'
  }[currentFolder];

  const folderDescription = {
    inbox: 'Your recent messages',
    starred: 'Your important messages',
    sent: 'Messages you have sent',
    drafts: 'Messages saved for later',
    trash: 'Deleted messages'
  }[currentFolder];

  if (!user) {
    return (
      <>
        <style>{`
          * { box-sizing: border-box; }

          .login-page {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 24px;
            background: #f1f5f9;
            font-family: Arial, sans-serif;
          }

          .login-card {
            width: 100%;
            max-width: 430px;
            padding: 38px;
            background: #fff;
            border: 1px solid #e2e8f0;
            border-radius: 16px;
            box-shadow: 0 12px 35px rgba(16,47,89,.09);
            text-align: center;
          }

          .login-logo {
            display: block;
            width: 210px;
            max-width: 85%;
            height: auto;
            margin: 0 auto 28px;
          }

          #loginForm {
            display: flex;
            flex-direction: column;
            gap: 11px;
            text-align: left;
          }

          #loginForm label {
            margin-top: 8px;
            color: #173f75;
            font-size: 14px;
            font-weight: 600;
          }

          #loginForm input {
            width: 100%;
            padding: 14px;
            border: 1px solid #d7e0eb;
            border-radius: 8px;
            font-size: 15px;
            outline: none;
          }

          #loginForm input:focus {
            border-color: #245b95;
            box-shadow: 0 0 0 3px rgba(36,91,149,.1);
          }

          .primary-btn {
            margin-top: 12px;
            padding: 14px;
            border: none;
            border-radius: 8px;
            background: #173f75;
            color: white;
            font-size: 15px;
            font-weight: 600;
            cursor: pointer;
          }

          .primary-btn:disabled {
            opacity: .6;
            cursor: not-allowed;
          }

          .login-error {
            color: #b42318;
            font-size: 13px;
          }

          .login-help {
            margin: 25px 0 18px;
            color: #64748b;
            font-size: 13px;
            line-height: 1.6;
          }

          .login-footer {
            padding-top: 18px;
            border-top: 1px solid #e2e8f0;
            color: #173f75;
            font-size: 13px;
            font-weight: 600;
          }

          @media (max-width: 480px) {
            .login-card { padding: 28px 22px; }
          }
        `}</style>

        <main className="login-page">
          <section className="login-card">

            <img
              src="/presbymail-logo.png"
              alt="PresbyMail - Presbyterian Church of Nigeria"
              className="login-logo"
            />

            <form id="loginForm" onSubmit={handleLogin}>

              <label htmlFor="email">
                Institutional Email
              </label>

              <input
                id="email"
                type="email"
                placeholder="name@pcnonline.ng"
                value={email}
                onChange={event => setEmail(event.target.value)}
                autoComplete="username"
                required
              />

              <label htmlFor="password">
                Password
              </label>

              <input
                id="password"
                type="password"
                placeholder="Enter your password"
                value={password}
                onChange={event => setPassword(event.target.value)}
                autoComplete="current-password"
                required
              />

              {error && (
                <p className="login-error" role="alert">
                  {error}
                </p>
              )}

              <button
                type="submit"
                className="primary-btn"
                disabled={loading}
              >
                {loading ? 'Signing in...' : 'Sign In'}
              </button>

            </form>

            <p className="login-help">
              Need assistance? Contact your church email administrator.
            </p>

            <footer className="login-footer">
              Presbyterian Church of Nigeria
            </footer>

          </section>
        </main>
      </>
    );
  }

  return (
    <>
      <style>{`
        * {
          box-sizing: border-box;
        }

        body {
          margin: 0;
          background: #f3f6fa;
          font-family: Arial, Helvetica, sans-serif;
          color: #25364a;
        }

        button {
          font-family: inherit;
        }

        .mail-app {
          min-height: 100vh;
        }

        .topbar {
          min-height: 88px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 20px;
          padding: 12px 30px;
          background: linear-gradient(110deg, #102f59, #173f75 60%, #245b95);
          color: #fff;
          box-shadow: 0 3px 12px rgba(16,47,89,.16);
        }

        .brand {
          display: flex;
          align-items: center;
          gap: 15px;
          min-width: 0;
        }

        .header-logo {
          width: 65px;
          height: 65px;
          object-fit: contain;
          flex-shrink: 0;
          background: #fff;
          border-radius: 9px;
          padding: 3px;
        }

        .brand-text {
          min-width: 0;
        }

        .brand-text strong {
          display: block;
          font-size: 22px;
          font-weight: 700;
          letter-spacing: -.3px;
        }

        .brand-text p {
          margin: 5px 0 0;
          color: rgba(255,255,255,.88);
          font-size: 11px;
          line-height: 1.4;
        }

        .top-actions {
          display: flex;
          align-items: center;
          gap: 15px;
          flex-shrink: 0;
        }

        .user-email {
          max-width: 250px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-size: 13px;
          color: #fff;
        }

        .logout-btn {
          padding: 10px 16px;
          border: 1px solid rgba(255,255,255,.65);
          border-radius: 7px;
          background: rgba(255,255,255,.08);
          color: #fff;
          cursor: pointer;
        }

        .logout-btn:hover {
          background: rgba(255,255,255,.17);
        }

        .mobile-menu-btn {
          display: none;
          border: 1px solid rgba(255,255,255,.45);
          border-radius: 7px;
          background: transparent;
          color: #fff;
          padding: 9px 12px;
          font-size: 20px;
          cursor: pointer;
        }

        .workspace {
          display: flex;
          min-height: calc(100vh - 88px);
        }

        .folder-panel {
          width: 245px;
          flex: 0 0 245px;
          display: flex;
          flex-direction: column;
          padding: 26px 16px;
          background: #fff;
          border-right: 1px solid #e0e7ef;
        }

        .compose-placeholder {
          width: 100%;
          margin-bottom: 28px;
          padding: 14px 18px;
          border: none;
          border-radius: 8px;
          background: #173f75;
          color: #fff;
          font-size: 15px;
          font-weight: 600;
          text-align: left;
          cursor: default;
          opacity: .95;
        }

        .folder-heading {
          margin: 0 12px 12px;
          color: #8794a5;
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 1px;
          text-transform: uppercase;
        }

        .folder-list {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }

        .folder-button {
          width: 100%;
          display: flex;
          align-items: center;
          gap: 13px;
          padding: 13px 14px;
          border: none;
          border-radius: 8px;
          background: transparent;
          color: #42536a;
          font-size: 14px;
          text-align: left;
          cursor: pointer;
          transition: background .15s ease, color .15s ease;
        }

        .folder-button:hover {
          background: #f1f5fa;
        }

        .folder-button.active {
          background: #eaf1fa;
          color: #173f75;
          font-weight: 700;
        }

        .folder-icon {
          width: 21px;
          text-align: center;
          font-size: 17px;
        }

        .folder-footer {
          margin-top: auto;
          padding: 20px 12px 0;
          border-top: 1px solid #edf0f4;
          color: #8a97a8;
          font-size: 11px;
          line-height: 1.6;
        }

        .main-panel {
          flex: 1;
          min-width: 0;
          padding: 30px;
        }

        .mail-surface {
          min-height: 600px;
          overflow: hidden;
          border: 1px solid #e1e7ef;
          border-radius: 12px;
          background: #fff;
          box-shadow: 0 3px 14px rgba(20,48,80,.035);
        }

        .toolbar {
          min-height: 92px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 15px;
          padding: 22px 25px;
          border-bottom: 1px solid #e8edf3;
        }

        .toolbar h2 {
          margin: 0;
          color: #173f75;
          font-size: 23px;
          font-weight: 700;
        }

        .toolbar p {
          margin: 6px 0 0;
          color: #8290a1;
          font-size: 13px;
        }

        .mail-search-form {
          display: flex;
          align-items: center;
          gap: 8px;
          flex: 1;
          max-width: 520px;
          margin-left: auto;
        }

        .mail-search-input {
          flex: 1;
          min-width: 150px;
          padding: 11px 13px;
          border: 1px solid #d7e0eb;
          border-radius: 7px;
          background: #fff;
          color: #25364a;
          font: inherit;
          font-size: 13px;
          outline: none;
        }

        .mail-search-input:focus {
          border-color: #245b95;
          box-shadow: 0 0 0 3px rgba(36,91,149,.09);
        }

        .mail-search-button,
        .mail-search-clear {
          padding: 11px 14px;
          border-radius: 7px;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
        }

        .mail-search-button {
          border: 1px solid #173f75;
          background: #173f75;
          color: #fff;
        }

        .mail-search-button:disabled {
          opacity: .55;
          cursor: wait;
        }

        .mail-search-clear {
          border: 1px solid #cbd8e7;
          background: #fff;
          color: #42536a;
        }

        .inbox-count {
          padding: 7px 11px;
          border-radius: 20px;
          background: #f0f4f9;
          color: #61738a;
          font-size: 12px;
          white-space: nowrap;
        }

        .message-list {
          display: flex;
          flex-direction: column;
        }

        .message {
          min-height: 91px;
          display: flex;
          align-items: center;
          gap: 15px;
          padding: 17px 23px;
          border-bottom: 1px solid #edf1f5;
          background: #fff;
          cursor: pointer;
          transition: background .15s ease;
        }

        .message:hover {
          background: #f8fafd;
        }

        .message.unread {
          background: #f7faff;
        }

        .avatar {
          width: 43px;
          height: 43px;
          flex: 0 0 43px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 50%;
          background: #e7eef8;
          color: #214f83;
          font-size: 16px;
          font-weight: 700;
        }

        .message-info {
          flex: 1;
          min-width: 0;
        }

        .message-info h4 {
          margin: 0 0 4px;
          color: #263b53;
          font-size: 14px;
          font-weight: 600;
          overflow-wrap: anywhere;
        }

        .message.unread .message-info h4 {
          color: #173f75;
          font-weight: 700;
        }

        .message-address {
          margin: 0 0 4px;
          color: #8b98a8;
          font-size: 11px;
          overflow-wrap: anywhere;
        }

        .message-subject {
          margin: 0;
          color: #68798d;
          font-size: 13px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .message-indicators {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 9px;
          flex-shrink: 0;
        }

        .star-button {
          border: none;
          background: transparent;
          color: #9aa8b8;
          font-size: 22px;
          padding: 4px;
          cursor: pointer;
        }

        .star-button.starred {
          color: #d69b00;
        }

        .star-button:disabled {
          opacity: .5;
          cursor: wait;
        }

        .unread-label {
          padding: 4px 7px;
          border-radius: 12px;
          background: #e7f0fc;
          color: #245b95;
          font-size: 10px;
          font-weight: 600;
        }

        .message-date {
          min-width: 100px;
          color: #8b98a8;
          font-size: 11px;
          text-align: right;
        }

        .inbox-status {
          padding: 25px;
          color: #718096;
          text-align: center;
          font-size: 14px;
        }

        .inbox-error {
          margin: 18px 22px;
          padding: 13px 15px;
          border: 1px solid #f2c7c4;
          border-radius: 7px;
          background: #fff5f4;
          color: #a3322b;
          font-size: 13px;
        }

        .inbox-error button {
          margin-left: 10px;
          border: none;
          background: transparent;
          color: #173f75;
          font-weight: 600;
          cursor: pointer;
        }

        .inbox-empty {
          padding: 65px 20px;
          text-align: center;
        }

        .inbox-empty h3 {
          margin: 0 0 9px;
          color: #314b69;
          font-size: 18px;
        }

        .inbox-empty p {
          margin: 0;
          color: #8794a5;
          font-size: 13px;
        }

        .load-more-container {
          padding: 22px;
          text-align: center;
        }

        .load-more-btn {
          padding: 11px 22px;
          border: 1px solid #cbd8e7;
          border-radius: 7px;
          background: #fff;
          color: #173f75;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }

        .load-more-btn:hover {
          background: #f2f6fb;
        }

        .load-more-btn:disabled {
          opacity: .6;
          cursor: wait;
        }

        .reader {
          padding: 24px;
        }

        .reader-toolbar {
          display: flex;
          align-items: center;
          gap: 12px;
          margin-bottom: 22px;
        }

        .back-button {
          padding: 10px 15px;
          border: 1px solid #dce4ee;
          border-radius: 7px;
          background: #fff;
          color: #173f75;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }

        .back-button:hover {
          background: #f2f6fb;
        }

        .reader-card {
          padding: 28px;
          border: 1px solid #e1e7ef;
          border-radius: 10px;
          background: #fff;
        }

        .reader-card h2 {
          margin: 0 0 22px;
          color: #173f75;
          font-size: 23px;
          overflow-wrap: anywhere;
        }

        .reader-details {
          color: #64748b;
          font-size: 13px;
          line-height: 1.8;
          overflow-wrap: anywhere;
        }

        .reader-details p {
          margin: 5px 0;
        }

        .reader-star {
          margin: 17px 0;
          padding: 9px 13px;
          border: 1px solid #dce4ee;
          border-radius: 7px;
          background: #fff;
          color: #64748b;
          cursor: pointer;
        }

        .reader-star.starred {
          color: #bd8700;
        }

        .reader-divider {
          margin: 22px 0;
          border: 0;
          border-top: 1px solid #e2e8f0;
        }

        .email-frame {
          width: 100%;
          min-height: 500px;
          border: none;
          background: #fff;
        }

        .email-plain-text {
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          font-family: Arial, sans-serif;
          font-size: 15px;
          line-height: 1.7;
          color: #333;
        }

        .attachment-list {
          display: flex;
          flex-direction: column;
          gap: 11px;
        }

        .attachment-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 12px;
          padding: 14px;
          border: 1px solid #dce4ee;
          border-radius: 8px;
          background: #f8fafc;
        }

        .attachment-item strong {
          overflow-wrap: anywhere;
        }

        .attachment-item p {
          margin: 5px 0 0;
          color: #75849a;
          font-size: 12px;
        }

        .download-button {
          padding: 9px 15px;
          border-radius: 6px;
          background: #174477;
          color: #fff;
          text-decoration: none;
          font-size: 13px;
        }

        .compose-backdrop {
          position: fixed; z-index: 2000; inset: 0; display: flex;
          align-items: center; justify-content: center; padding: 18px;
          background: rgba(12, 27, 45, .48);
        }
        .compose-window {
          width: 100%; max-width: 680px; max-height: calc(100vh - 36px);
          overflow-y: auto; border-radius: 12px; background: #fff;
          box-shadow: 0 20px 60px rgba(10, 30, 55, .25);
        }
        .compose-header {
          display: flex; align-items: center; justify-content: space-between;
          gap: 15px; padding: 18px 22px; background: #173f75; color: #fff;
        }
        .compose-header h2 { margin: 0; font-size: 18px; }
        .compose-close {
          border: 1px solid rgba(255,255,255,.55); border-radius: 6px;
          padding: 6px 10px; background: transparent; color: #fff;
          font-size: 18px; cursor: pointer;
        }
        .compose-form { display: flex; flex-direction: column; gap: 13px; padding: 22px; }
        .compose-form label {
          display: flex; flex-direction: column; gap: 6px;
          color: #42536a; font-size: 13px; font-weight: 600;
        }
        .compose-form input, .compose-form textarea {
          width: 100%; padding: 11px 12px; border: 1px solid #d7e0eb;
          border-radius: 7px; background: #fff; color: #25364a;
          font: inherit; font-size: 14px; outline: none;
        }
        .compose-form input:focus, .compose-form textarea:focus {
          border-color: #245b95; box-shadow: 0 0 0 3px rgba(36,91,149,.09);
        }
        .compose-form textarea { min-height: 210px; resize: vertical; line-height: 1.6; }
        .compose-hint { margin: -4px 0 0; color: #8290a1; font-size: 11px; font-weight: 400; }
        .compose-error {
          padding: 11px 13px; border: 1px solid #f2c7c4; border-radius: 7px;
          background: #fff5f4; color: #a3322b; font-size: 13px;
        }
        .compose-actions {
          display: flex; align-items: center; justify-content: space-between;
          flex-wrap: wrap; gap: 12px; padding-top: 5px;
        }
        .compose-send {
          border: none; border-radius: 7px; padding: 12px 22px;
          background: #173f75; color: #fff; font-size: 14px;
          font-weight: 600; cursor: pointer;
        }
        .compose-send:disabled { opacity: .6; cursor: wait; }
        .compose-save {
          border: 1px solid #cbd8e7; border-radius: 7px; padding: 11px 17px;
          background: #edf3fa; color: #173f75; font-weight: 600; cursor: pointer;
        }
        .compose-save:disabled { opacity: .6; cursor: wait; }
        .compose-cancel {
          border: 1px solid #d7e0eb; border-radius: 7px; padding: 11px 17px;
          background: #fff; color: #42536a; cursor: pointer;
        }
        .mobile-overlay { display: none; }

        @media (max-width: 800px) {
          .topbar {
            min-height: 76px;
            padding: 10px 15px;
          }

          .header-logo {
            width: 49px;
            height: 49px;
          }

          .brand {
            gap: 10px;
          }

          .brand-text strong {
            font-size: 17px;
          }

          .brand-text p {
            display: none;
          }

          .user-email {
            display: none;
          }

          .mobile-menu-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
          }

          .workspace {
            min-height: calc(100vh - 76px);
          }

          .folder-panel {
            position: fixed;
            z-index: 1002;
            top: 76px;
            bottom: 0;
            left: 0;
            width: 275px;
            max-width: 85vw;
            transform: translateX(-105%);
            transition: transform .22s ease;
            box-shadow: 8px 0 25px rgba(15,35,60,.12);
          }

          .folder-panel.mobile-open {
            transform: translateX(0);
          }

          .mobile-overlay.visible {
            display: block;
            position: fixed;
            z-index: 1001;
            inset: 76px 0 0;
            background: rgba(12,27,45,.38);
          }

          .main-panel {
            width: 100%;
            padding: 14px;
          }

          .mail-surface {
            min-height: calc(100vh - 105px);
          }

          .toolbar {
            min-height: 78px;
            padding: 17px;
            flex-wrap: wrap;
          }

          .mail-search-form {
            order: 3;
            flex-basis: 100%;
            max-width: none;
            margin-left: 0;
          }

          .toolbar h2 {
            font-size: 20px;
          }

          .message {
            gap: 10px;
            padding: 14px 12px;
          }

          .avatar {
            width: 38px;
            height: 38px;
            flex-basis: 38px;
            font-size: 14px;
          }

          .message-date {
            min-width: auto;
            font-size: 10px;
          }

          .message-indicators {
            gap: 4px;
          }

          .unread-label {
            display: none;
          }

          .reader {
            padding: 14px;
          }

          .reader-card {
            padding: 18px;
          }

          .reader-card h2 {
            font-size: 20px;
          }
        }

        @media (max-width: 480px) {
          .top-actions {
            gap: 8px;
          }

          .logout-btn {
            padding: 8px 10px;
            font-size: 12px;
          }

          .toolbar {
            align-items: flex-start;
          }

          .mail-search-form {
            flex-wrap: wrap;
          }

          .mail-search-input {
            flex-basis: 100%;
          }

          .inbox-count {
            font-size: 10px;
          }

          .message {
            align-items: flex-start;
          }

          .message-info h4 {
            font-size: 13px;
          }

          .message-subject {
            font-size: 12px;
          }

          .message-date {
            display: none;
          }

          .star-button {
            font-size: 20px;
          }

          .reader {
            padding: 10px;
          }

          .reader-card {
            padding: 15px;
          }

          .email-frame {
            min-height: 420px;
          }
        }
      `}</style>

      <main className="mail-app">

        <header className="topbar">

          <div className="brand">

            <button
              type="button"
              className="mobile-menu-btn"
              aria-label="Open mail folders"
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            >
              ☰
            </button>

            <img
              src="/presbymail-logo.png"
              alt="PresbyMail"
              className="header-logo"
            />

            <div className="brand-text">
              <strong>PresbyMail</strong>
              <p>
                The Official Institutional Mail of the Presbyterian Church of Nigeria.
              </p>
            </div>

          </div>

          <div className="top-actions">
            <span className="user-email">{user}</span>

            <button
              className="logout-btn"
              onClick={handleLogout}
            >
              Sign Out
            </button>
          </div>

        </header>

        <div className="workspace">

          <div
            className={`mobile-overlay ${mobileMenuOpen ? 'visible' : ''}`}
            onClick={() => setMobileMenuOpen(false)}
          />

          <aside
            className={`folder-panel ${mobileMenuOpen ? 'mobile-open' : ''}`}
          >

            <button
              type="button"
              className="compose-placeholder"
              onClick={() => {
                setComposeError('');
                setComposeNotice('');
                setComposeOpen(true);
                setMobileMenuOpen(false);
              }}
            >
              ＋ &nbsp; Compose
            </button>

            <p className="folder-heading">
              Mail folders
            </p>

            <nav className="folder-list" aria-label="Mail folders">

              {folders.map(folder => (
                <button
                  key={folder.id}
                  type="button"
                  className={`folder-button ${currentFolder === folder.id ? 'active' : ''}`}
                  onClick={() => changeFolder(folder.id)}
                  aria-current={currentFolder === folder.id ? 'page' : undefined}
                >
                  <span className="folder-icon">
                    {folder.icon}
                  </span>

                  <span>{folder.label}</span>
                </button>
              ))}

            </nav>

            <div className="folder-footer">
              Presbyterian Church of Nigeria
              <br />
              Official Institutional Mail
            </div>

          </aside>

          <section className="main-panel">

            <div className="mail-surface">

              {composeNotice && (
                <div role="status" style={{
                  margin: '16px 22px 0', padding: '12px 14px',
                  border: '1px solid #b7dfc5', borderRadius: '7px',
                  background: '#f0faf3', color: '#21633b', fontSize: '13px'
                }}>
                  {composeNotice}
                  <button type="button" onClick={() => setComposeNotice('')}
                    style={{ float: 'right', border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer' }}>
                    Dismiss
                  </button>
                </div>
              )}


              {selectedMessage ? (

                <div className="reader">

                  <div className="reader-toolbar">
                    <button
                      type="button"
                      onClick={backToFolder}
                      className="back-button"
                    >
                      ← Back to {folderTitle}
                    </button>
                  </div>

                  <div className="reader-card">

                    <h2>
                      {selectedMessage.subject || '(No subject)'}
                    </h2>

                    <div className="reader-details">
                      <p>
                        <strong>From:</strong> {selectedMessage.from || 'Unknown'}
                      </p>

                      <p>
                        <strong>To:</strong> {selectedMessage.to || 'Not available'}
                      </p>

                      {selectedMessage.cc && (
                        <p>
                          <strong>CC:</strong> {selectedMessage.cc}
                        </p>
                      )}

                      {selectedMessage.bcc && (
                        <p>
                          <strong>BCC:</strong> {selectedMessage.bcc}
                        </p>
                      )}

                      <p>
                        <strong>Date:</strong> {formatDate(selectedMessage.date)}
                      </p>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', margin: '16px 0' }}>
                      {selectedMessage.folder === 'trash' ? (
                        <>
                          <button type="button" className="download-button" onClick={restoreSelectedFromTrash}>Restore to Inbox</button>
                          <button type="button" onClick={permanentlyDeleteSelected} style={{ border: '1px solid #b42318', color: '#b42318', background: '#fff', borderRadius: '7px', padding: '9px 13px', cursor: 'pointer' }}>Delete permanently</button>
                        </>
                      ) : (
                        <button type="button" onClick={moveSelectedToTrash} style={{ border: '1px solid #b42318', color: '#b42318', background: '#fff', borderRadius: '7px', padding: '9px 13px', cursor: 'pointer' }}>Move to Trash</button>
                      )}
                    </div>

                    <button
                      type="button"
                      className={`reader-star ${selectedMessage.starred ? 'starred' : ''}`}
                      onClick={() => toggleStar({
                        id: selectedMessage.uid,
                        folder: selectedMessage.folder || 'inbox',
                        starred: selectedMessage.starred
                      })}
                      disabled={starLoading.includes(
                        `${selectedMessage.folder || 'inbox'}:${selectedMessage.uid}`
                      )}
                    >
                      {selectedMessage.starred
                        ? '★ Starred'
                        : '☆ Add to Starred'}
                    </button>

                    <hr className="reader-divider" />

                    <div style={{ minWidth: 0, overflow: 'hidden' }}>

                      {selectedMessage.html ? (
                        <iframe
                          title="Email content"
                          sandbox=""
                          referrerPolicy="no-referrer"
                          srcDoc={`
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
                            <body>${selectedMessage.html}</body>
                            </html>
                          `}
                          className="email-frame"
                        />
                      ) : (
                        <pre className="email-plain-text">
                          {selectedMessage.text ||
                            'No readable email content found.'}
                        </pre>
                      )}

                    </div>

                    {selectedMessage.attachments?.length > 0 && (
                      <div style={{ marginTop: '30px' }}>

                        <hr className="reader-divider" />

                        <h3 style={{ color: '#173f75' }}>
                          Attachments ({selectedMessage.attachments.length})
                        </h3>

                        <div className="attachment-list">

                          {selectedMessage.attachments.map(file => (
                            <div
                              key={file.index}
                              className="attachment-item"
                            >

                              <div style={{ minWidth: 0 }}>
                                <strong>{file.filename}</strong>

                                <p>
                                  {Math.round((file.size || 0) / 1024)} KB
                                </p>
                              </div>

                              <a
                                href={`/api/message/${encodeURIComponent(selectedMessage.uid)}/attachment/${encodeURIComponent(file.index)}?folder=${encodeURIComponent(selectedMessage.folder || 'inbox')}`}
                                download={file.filename}
                                className="download-button"
                              >
                                Download
                              </a>

                            </div>
                          ))}

                        </div>
                      </div>
                    )}

                  </div>

                </div>

              ) : (

                <>

                  <div className="toolbar">

                    <div>
                      <h2>{folderTitle}</h2>
                      <p>{activeSearch ? `Search results for “${activeSearch}”` : folderDescription}</p>
                    </div>

                    {['inbox', 'sent', 'drafts'].includes(currentFolder) && (
                      <form
                        className="mail-search-form"
                        onSubmit={event => {
                          event.preventDefault();
                          searchFolder(searchTerm);
                        }}
                        role="search"
                      >
                        <input
                          className="mail-search-input"
                          type="search"
                          value={searchTerm}
                          onChange={event => setSearchTerm(event.target.value)}
                          placeholder="Search sender, subject or message..."
                          aria-label={`Search ${folderTitle}`}
                          maxLength={200}
                        />
                        <button
                          className="mail-search-button"
                          type="submit"
                          disabled={searchLoading || !searchTerm.trim()}
                        >
                          {searchLoading ? 'Searching...' : 'Search'}
                        </button>
                        {activeSearch && (
                          <button
                            className="mail-search-clear"
                            type="button"
                            onClick={clearMailboxSearch}
                          >
                            Clear
                          </button>
                        )}
                      </form>
                    )}

                    <div className="inbox-count">
                      {messages.length} messages{currentFolder === 'inbox' ? ` · ${unreadCount} unread` : ''}
                      {notificationPermission === 'default' && (
                        <button type="button" onClick={enableNotifications} style={{ marginLeft: '10px', border: 0, background: 'transparent', color: '#17477f', cursor: 'pointer', fontWeight: 600 }}>
                          Enable notifications
                        </button>
                      )}
                      {notificationPermission === 'granted' && <span style={{ marginLeft: '10px', color: '#26734d' }}>Notifications on</span>}
                    </div>

                  </div>

                  {currentFolder !== 'drafts' && messages.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', padding: '12px 18px', borderBottom: '1px solid #e7edf4', background: '#f8fbff' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', marginRight: '8px', fontSize: '13px', color: '#334155' }}>
                        <input type="checkbox" checked={messages.length > 0 && messages.every(message => selectedBulkIds.includes(bulkKey(message)))} onChange={toggleSelectAllVisible} />
                        Select all on this page
                      </label>
                      <span style={{ fontSize: '13px', color: '#64748b' }}>{selectedBulkIds.length} selected</span>
                      {selectedBulkIds.length > 0 && <>
                        <button type="button" disabled={bulkBusy} onClick={() => runBulkAction('read')} style={bulkButtonStyle}>Mark read</button>
                        <button type="button" disabled={bulkBusy} onClick={() => runBulkAction('unread')} style={bulkButtonStyle}>Mark unread</button>
                        <button type="button" disabled={bulkBusy} onClick={() => runBulkAction('star')} style={bulkButtonStyle}>Star</button>
                        <button type="button" disabled={bulkBusy} onClick={() => runBulkAction('unstar')} style={bulkButtonStyle}>Unstar</button>
                        {currentFolder !== 'trash' && <button type="button" disabled={bulkBusy} onClick={() => runBulkAction('trash')} style={{ ...bulkButtonStyle, color: '#b42318', borderColor: '#f1c5c1' }}>Move to Trash</button>}
                        <button type="button" disabled={bulkBusy} onClick={() => setSelectedBulkIds([])} style={bulkButtonStyle}>Clear selection</button>
                      </>}
                    </div>
                  )}

                  {starError && (
                    <div className="inbox-error" role="alert">
                      {starError}
                      <button onClick={() => setStarError('')}>
                        Dismiss
                      </button>
                    </div>
                  )}

                  {(loading || searchLoading) && (
                    <p className="inbox-status">
                      {searchLoading ? 'Searching your mailbox...' : `Loading ${folderTitle.toLowerCase()}...`}
                    </p>
                  )}

                  {error && (
                    <div className="inbox-error" role="alert">
                      {error}
                      <button
                        onClick={() => fetchFolder(currentFolder)}
                      >
                        Try Again
                      </button>
                    </div>
                  )}

                  {readerError && (
                    <div className="inbox-error" role="alert">
                      {readerError}
                      <button onClick={() => setReaderError('')}>
                        Dismiss
                      </button>
                    </div>
                  )}

                  {openingMessage && (
                    <p className="inbox-status">
                      Opening email...
                    </p>
                  )}

                  {!loading && !searchLoading && !error && messages.length === 0 && (
                    <div className="inbox-empty">
                      <h3>
                        {currentFolder === 'starred'
                          ? 'No starred messages yet'
                          : currentFolder === 'sent'
                            ? 'No sent messages found'
                            : currentFolder === 'drafts'
                              ? 'No saved drafts'
                              : currentFolder === 'trash'
                                ? 'Trash is empty'
                                : 'Your inbox is empty'}
                      </h3>

                      <p>
                        {currentFolder === 'starred'
                          ? 'Emails you star will appear here.'
                          : currentFolder === 'sent'
                            ? 'Emails you send will appear here.'
                            : currentFolder === 'drafts'
                              ? 'Messages you save for later will appear here.'
                              : currentFolder === 'trash'
                                ? 'Emails you move to Trash will appear here.'
                                : 'New messages will appear here.'}
                      </p>
                    </div>
                  )}

                  <div className="message-list">

                    {messages.map(message => (
                      <article
                        className={`message ${message.unread ? 'unread' : ''}`}
                        key={`${message.folder}:${message.id}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => openMessage(message)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            openMessage(message);
                          }
                        }}
                      >

                        {currentFolder !== 'drafts' && <input
                          type="checkbox"
                          aria-label={`Select ${message.subject || 'email'}`}
                          checked={selectedBulkIds.includes(bulkKey(message))}
                          onClick={event => event.stopPropagation()}
                          onChange={() => toggleBulkSelection(message)}
                          style={{ width: '16px', height: '16px', margin: '0 12px 0 4px', flexShrink: 0, cursor: 'pointer' }}
                        />}

                        <div className="avatar">
                          {message.sender.charAt(0).toUpperCase()}
                        </div>

                        <div className="message-info">

                          <h4>
                            {currentFolder === 'sent' || currentFolder === 'drafts'
                              ? `To: ${message.recipient || 'No recipient yet'}`
                              : message.sender}
                          </h4>

                          {currentFolder !== 'sent' && currentFolder !== 'drafts' && (
                            <p className="message-address">
                              {message.address}
                            </p>
                          )}

                          <p className="message-subject">
                            {message.subject}
                          </p>

                        </div>

                        <div className="message-indicators">

                          {currentFolder !== 'drafts' && <button
                            type="button"
                            title={message.starred ? 'Remove star' : 'Add star'}
                            aria-label={message.starred ? 'Remove star' : 'Add star'}
                            disabled={starLoading.includes(
                              `${message.folder}:${message.id}`
                            )}
                            className={`star-button ${message.starred ? 'starred' : ''}`}
                            onClick={event => {
                              event.stopPropagation();
                              toggleStar(message);
                            }}
                          >
                            {message.starred ? '★' : '☆'}
                          </button>}

                          {message.unread && (
                            <span className="unread-label">
                              Unread
                            </span>
                          )}

                          <span className="message-date">
                            {message.date}
                          </span>

                        </div>

                      </article>
                    ))}

                  </div>

                  {hasMore && !loading && (
                    <div className="load-more-container">
                      <button
                        className="load-more-btn"
                        disabled={loadingMore}
                        onClick={() => activeSearch
                          ? searchFolder(activeSearch, nextBefore)
                          : fetchFolder(currentFolder, nextBefore)}
                      >
                        {loadingMore ? 'Loading...' : 'Load More Messages'}
                      </button>
                    </div>
                  )}

                </>

              )}

            </div>

          </section>

        </div>

        {composeOpen && (
          <div className="compose-backdrop"
            onMouseDown={event => {
              if (event.target === event.currentTarget && !sending && !savingDraft) {
                setComposeOpen(false);
                resetCompose();
              }
            }}>
            <section className="compose-window" role="dialog" aria-modal="true" aria-labelledby="compose-title">
              <div className="compose-header">
                <h2 id="compose-title">{currentDraftUid ? 'Edit Draft' : 'New Message'}</h2>
                <button type="button" className="compose-close" aria-label="Close compose window"
                  disabled={sending || savingDraft} onClick={() => { setComposeOpen(false); resetCompose(); }}>
                  ×
                </button>
              </div>

              <form className="compose-form" onSubmit={handleSendEmail}>
                <label>
                  To
                  <input type="text" value={composeTo}
                    onChange={event => setComposeTo(event.target.value)}
                    placeholder="recipient@example.com" autoComplete="off" required />
                  <span className="compose-hint">Separate multiple email addresses with commas or semicolons.</span>
                </label>

                <label>CC
                  <input type="text" value={composeCc}
                    onChange={event => setComposeCc(event.target.value)}
                    placeholder="Optional" autoComplete="off" />
                </label>

                <label>BCC
                  <input type="text" value={composeBcc}
                    onChange={event => setComposeBcc(event.target.value)}
                    placeholder="Optional" autoComplete="off" />
                </label>

                <label>Subject
                  <input type="text" value={composeSubject}
                    onChange={event => setComposeSubject(event.target.value)}
                    placeholder="Enter email subject" maxLength={200} />
                </label>

                <label>Message
                  <textarea value={composeMessage}
                    onChange={event => setComposeMessage(event.target.value)}
                    placeholder="Write your message here..." maxLength={100000} required />
                </label>

                <label>Attach files
                  <input type="file" multiple disabled={sending || savingDraft}
                    onChange={event => {
                      const selected = Array.from(event.target.files || []);
                      const total = selected.reduce((sum, file) => sum + file.size, 0);
                      if (selected.length > 5) {
                        setComposeError('You can attach a maximum of 5 files.');
                        event.target.value = '';
                        setComposeAttachments([]);
                      } else if (selected.some(file => file.size > 10 * 1024 * 1024)) {
                        setComposeError('Each attachment must be 10 MB or smaller.');
                        event.target.value = '';
                        setComposeAttachments([]);
                      } else if (total > 20 * 1024 * 1024) {
                        setComposeError('The combined attachment size cannot exceed 20 MB.');
                        event.target.value = '';
                        setComposeAttachments([]);
                      } else {
                        setComposeError('');
                        setComposeAttachments(selected);
                      }
                    }} />
                  <span className="compose-hint">Maximum 5 files; each file up to 10 MB; combined size up to 20 MB.</span>
                </label>

                {savedDraftAttachments.length > 0 && (
                  <div className="compose-hint">
                    <strong>Files already saved with this draft:</strong>
                    {savedDraftAttachments.map((file, index) => (
                      <div key={`saved-${index}`}>{file.filename}</div>
                    ))}
                    These files will stay attached when you send or save this draft. If you upload a file with the same name, it will replace the saved copy.
                  </div>
                )}

                {composeAttachments.length > 0 && (
                  <div className="compose-hint">
                    {composeAttachments.map((file, index) => (
                      <div key={`${file.name}-${index}`}>{file.name} ({Math.ceil(file.size / 1024)} KB)</div>
                    ))}
                  </div>
                )}

                {composeError && <div className="compose-error" role="alert">{composeError}</div>}

                <div className="compose-actions">
                  <div style={{ display: 'flex', gap: '9px', flexWrap: 'wrap' }}>
                    <button type="submit" className="compose-send" disabled={sending || savingDraft}>
                      {sending ? 'Sending...' : 'Send Message'}
                    </button>
                    <button type="button" className="compose-save" disabled={sending || savingDraft}
                      onClick={handleSaveDraft}>
                      {savingDraft ? 'Saving...' : 'Save Draft'}
                    </button>
                  </div>
                  <button type="button" className="compose-cancel" disabled={sending || savingDraft}
                    onClick={() => { setComposeOpen(false); resetCompose(); }}>
                    Cancel
                  </button>
                </div>
              </form>
            </section>
          </div>
        )}

      </main>
    </>
  );
}
