import { useEffect, useState } from 'react';
import '../css/pwa.css';

export default function InstallApp() {
  const [prompt, setPrompt] = useState(null);
  const [installed, setInstalled] = useState(
    () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true
  );
  const [showHelp, setShowHelp] = useState(false);
  const [installing, setInstalling] = useState(false);
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  useEffect(() => {
    const available = event => { event.preventDefault(); setPrompt(event); };
    const complete = () => { setInstalled(true); setPrompt(null); };
    window.addEventListener('beforeinstallprompt', available);
    window.addEventListener('appinstalled', complete);
    return () => {
      window.removeEventListener('beforeinstallprompt', available);
      window.removeEventListener('appinstalled', complete);
    };
  }, []);

  async function install() {
    if (!prompt) { setShowHelp(value => !value); return; }
    setInstalling(true);
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } finally {
      setPrompt(null);
      setInstalling(false);
    }
  }

  if (installed || (!prompt && !isIos) || !window.isSecureContext) return null;

  return <aside className="pwa-install" aria-label="Install PresbyMail">
    {showHelp && <div className="pwa-help" role="status">
      Open PresbyMail in Safari, tap Share, then choose Add to Home Screen.
      <button type="button" aria-label="Dismiss installation instructions" onClick={() => setShowHelp(false)}>Close</button>
    </div>}
    <button className="pwa-install-button" type="button" onClick={install} disabled={installing}>
      {installing ? 'Installing…' : 'Install PresbyMail'}
    </button>
  </aside>;
}
