import { useEffect, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import '../css/editor.css';

function plainTextHtml(text) {
  return text.split(/\r?\n/).map(line => `<p>${line
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') || '<br>'}</p>`).join('');
}

export default function RichTextEditor({ initialHtml, initialText, onChange, disabled }) {
  const [showLink, setShowLink] = useState(false);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState('');
  const editor = useEditor({
    extensions: [StarterKit.configure({
      heading: false, code: false, codeBlock: false, horizontalRule: false,
      link: { openOnClick: false, protocols: ['http', 'https', 'mailto'] },
    })],
    content: initialHtml || plainTextHtml(initialText || ''),
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        role: 'textbox', 'aria-label': 'Message', 'aria-multiline': 'true',
        'aria-required': 'true', spellcheck: 'true',
      },
    },
    onCreate: ({ editor: current }) => onChange({
      html: current.isEmpty ? '' : current.getHTML(),
      text: current.getText({ blockSeparator: '\n' }),
    }),
    onUpdate: ({ editor: current }) => onChange({
      html: current.isEmpty ? '' : current.getHTML(),
      text: current.getText({ blockSeparator: '\n' }),
    }),
  });

  useEffect(() => { editor?.setEditable(!disabled); }, [editor, disabled]);

  if (!editor) return null;

  const commands = [
    ['Bold', 'B', 'bold', () => editor.chain().focus().toggleBold().run()],
    ['Italic', 'I', 'italic', () => editor.chain().focus().toggleItalic().run()],
    ['Underline', 'U', 'underline', () => editor.chain().focus().toggleUnderline().run()],
    ['Strikethrough', 'S', 'strike', () => editor.chain().focus().toggleStrike().run()],
    ['Bullet list', '• List', 'bulletList', () => editor.chain().focus().toggleBulletList().run()],
    ['Numbered list', '1. List', 'orderedList', () => editor.chain().focus().toggleOrderedList().run()],
    ['Clear formatting', 'Clear', null, () => editor.chain().focus().clearNodes().unsetAllMarks().run()],
  ];

  function applyLink() {
    const href = link.trim();
    if (href && !/^(https?:\/\/|mailto:)[^\s]+$/i.test(href)) {
      setLinkError('Use a full https://, http:// or mailto: address.');
      return;
    }
    const chain = editor.chain().focus().extendMarkRange('link');
    if (href) chain.setLink({ href }).run();
    else chain.unsetLink().run();
    setShowLink(false);
    setLinkError('');
  }

  return (
    <div className={`rich-editor${disabled ? ' is-disabled' : ''}`}>
      <div className="format-toolbar" role="toolbar" aria-label="Message formatting">
        {commands.map(([label, text, mark, action]) => (
          <button key={label} type="button" title={label} aria-label={label}
            aria-pressed={mark ? editor.isActive(mark) : undefined}
            disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={action}>
            {mark === 'bold' ? <strong>{text}</strong> : mark === 'italic' ? <em>{text}</em>
              : mark === 'underline' ? <u>{text}</u> : mark === 'strike' ? <s>{text}</s> : text}
          </button>
        ))}
        <button type="button" aria-label="Insert or edit link" title="Insert or edit link"
          aria-pressed={editor.isActive('link')} disabled={disabled}
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            setLink(editor.getAttributes('link').href || '');
            setLinkError('');
            setShowLink(value => !value);
          }}>Link</button>
        <button type="button" aria-label="Undo" disabled={disabled || !editor.can().undo()}
          onMouseDown={event => event.preventDefault()} onClick={() => editor.chain().focus().undo().run()}>Undo</button>
        <button type="button" aria-label="Redo" disabled={disabled || !editor.can().redo()}
          onMouseDown={event => event.preventDefault()} onClick={() => editor.chain().focus().redo().run()}>Redo</button>
      </div>
      {showLink && <div className="editor-link-panel">
        <label>Link address
          <input type="text" value={link} placeholder="https://example.com" disabled={disabled}
            onChange={event => setLink(event.target.value)} onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); applyLink(); }
              if (event.key === 'Escape') { event.preventDefault(); setShowLink(false); editor.commands.focus(); }
            }} />
        </label>
        <button type="button" disabled={disabled} onClick={applyLink}>{link.trim() ? 'Apply link' : 'Remove link'}</button>
        <button type="button" onClick={() => { setShowLink(false); editor.commands.focus(); }}>Cancel</button>
        {linkError && <p role="alert">{linkError}</p>}
      </div>}
      <EditorContent editor={editor} />
      <p className="editor-hint">Write your message above. Select text to format it. Ctrl/Cmd+B for bold; Ctrl/Cmd+I for italics.</p>
    </div>
  );
}
