/**
 * The message box of the email composer on a member's page (2026-12-30).
 *
 * It works like the compose window of a mail program: the message is shown
 * as it will arrive (same font, width, colours and spacing as the sent
 * email), formatting is applied with the toolbar or the usual keyboard
 * shortcuts, a link is made with the Link button, and formatting pasted in
 * from elsewhere is kept. Nothing is typed as a code any more, except the
 * {first_name} placeholder, which has its own button.
 *
 * What it hands back is a document (paragraphs of marked text), which the
 * send function turns into the email. See
 * supabase/functions/_shared/email-doc.ts.
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import Image from '@tiptap/extension-image';
import { Placeholder } from '@tiptap/extensions';
import { legacyTextToHtml, normalizeHref, type DocNode } from '../../../supabase/functions/_shared/email-doc.ts';

export interface EmailEditorHandle {
  /** Replace the message with text in the old typed codes (the saved drafts). */
  setFromLegacyText: (text: string) => void;
  clear: () => void;
  /** Put a link on a line of its own at the cursor. */
  insertLink: (words: string, href: string) => void;
  /** Put a picture at the cursor. `src` is only what the editor shows. */
  insertImage: (cid: string, src: string) => void;
}

interface Props {
  onChange: (doc: DocNode) => void;
  /** Pictures pasted or dropped onto the message. */
  onFiles: (files: File[]) => void;
  onPictureClick: () => void;
  canAddPicture: boolean;
  placeholder?: string;
  /** Extra buttons shown at the end of the toolbar. */
  extra?: ReactNode;
}

/** The colours offered. The first is the email's own text colour. */
const COLORS: Array<{ name: string; value: string | null }> = [
  { name: 'Black (normal)', value: null },
  { name: 'Grey', value: '#888888' },
  { name: 'Red', value: '#e02424' },
  { name: 'Orange', value: '#d9730d' },
  { name: 'Green', value: '#1e8e3e' },
  { name: 'Blue', value: '#0074d4' },
  { name: 'Purple', value: '#7c3aed' },
];

/** A picture belongs to the email only when the composer attached it, so a
 *  picture pasted along with text from a web page is left out here rather
 *  than shown and then silently missing from the email. */
const EmailImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      cid: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute('data-cid'),
        renderHTML: (attrs: { cid?: string | null }) => (attrs.cid ? { 'data-cid': attrs.cid } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'img[data-cid]' }];
  },
});

const EDITOR_CSS = `
.gl-email-paper { background: #ffffff; color: #1a1a1a; padding: 18px 20px; min-height: 280px; max-height: 70vh; overflow: auto; resize: vertical; cursor: text; border-radius: 0 0 8px 8px; }
.gl-email-paper .ProseMirror { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 16px; line-height: 1.6; max-width: 560px; min-height: 240px; outline: none; white-space: pre-wrap; word-wrap: break-word; }
.gl-email-paper .ProseMirror p { margin: 0; }
.gl-email-paper .ProseMirror ul, .gl-email-paper .ProseMirror ol { margin: 0; padding-left: 24px; }
.gl-email-paper .ProseMirror a { color: #0074d4; text-decoration: underline; cursor: text; }
.gl-email-paper .ProseMirror img { max-width: 100%; height: auto; border-radius: 8px; margin: 12px 0; display: block; }
.gl-email-paper .ProseMirror img.ProseMirror-selectednode { outline: 3px solid #0074d4; }
.gl-email-paper .ProseMirror p.is-editor-empty:first-child::before { content: attr(data-placeholder); color: #9aa0a6; float: left; height: 0; pointer-events: none; white-space: pre-wrap; }
.gl-email-tool { background: transparent; color: var(--text-dim); border: 1px solid transparent; border-radius: 6px; min-width: 32px; height: 32px; padding: 0 8px; font-size: 14px; font-family: 'Outfit', sans-serif; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
.gl-email-tool:hover:not(:disabled) { background: var(--surface); color: var(--text); }
.gl-email-tool[aria-pressed="true"] { background: var(--surface); border-color: var(--border); color: var(--text); }
.gl-email-tool:disabled { opacity: 0.45; cursor: not-allowed; }
.gl-email-sep { width: 1px; height: 20px; background: var(--border); margin: 0 4px; }
`;

function Tool({ label, pressed, disabled, onClick, children }: { label: string; pressed?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="gl-email-tool"
      title={label}
      aria-label={label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      disabled={disabled}
      // Keep the selection in the message while the button is pressed.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const fieldStyle = { width: '100%', padding: '8px 10px', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', fontFamily: "'Outfit', sans-serif", fontSize: 14 } as const;
const smallLabel = { display: 'block', fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 } as const;

function LinkBox({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const inLink = editor.isActive('link');
  const hasSelection = !editor.state.selection.empty;
  const needsWords = !inLink && !hasSelection;
  const [words, setWords] = useState('');
  const [address, setAddress] = useState<string>(inLink ? (editor.getAttributes('link').href ?? '') : '');
  const [problem, setProblem] = useState('');
  const firstField = useRef<HTMLInputElement>(null);
  useEffect(() => { firstField.current?.focus(); }, []);

  const apply = () => {
    const href = normalizeHref(address);
    if (!href) { setProblem('Enter a web address, like thegainslab.com/pricing'); return; }
    if (needsWords) {
      const shown = words.trim() || address.trim();
      editor.chain().focus().insertContent({ type: 'text', text: shown, marks: [{ type: 'link', attrs: { href } }] }).run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
    onClose();
  };
  const remove = () => {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    onClose();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); apply(); }
    if (e.key === 'Escape') { e.preventDefault(); editor.commands.focus(); onClose(); }
  };

  return (
    <div role="group" aria-label="Link" style={{ padding: 12, borderBottom: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
      {needsWords && (
        <div style={{ flex: '1 1 180px' }}>
          <label htmlFor="gl-link-words" style={smallLabel}>Words to show</label>
          <input id="gl-link-words" ref={firstField} value={words} onChange={(e) => setWords(e.target.value)} onKeyDown={onKey} placeholder="See the programs" style={fieldStyle} />
        </div>
      )}
      <div style={{ flex: '2 1 240px' }}>
        <label htmlFor="gl-link-address" style={smallLabel}>Web address</label>
        <input id="gl-link-address" ref={needsWords ? undefined : firstField} value={address} onChange={(e) => { setAddress(e.target.value); setProblem(''); }} onKeyDown={onKey} placeholder="thegainslab.com/pricing" style={fieldStyle} />
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" onClick={apply} style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 6, padding: '8px 14px', fontSize: 13, fontWeight: 600, fontFamily: "'Outfit', sans-serif", cursor: 'pointer' }}>
          {inLink ? 'Update link' : 'Add link'}
        </button>
        {inLink && (
          <button type="button" onClick={remove} style={{ background: 'transparent', color: 'var(--text-dim)', border: '1px solid var(--border)', borderRadius: 6, padding: '8px 14px', fontSize: 13, fontWeight: 600, fontFamily: "'Outfit', sans-serif", cursor: 'pointer' }}>
            Remove link
          </button>
        )}
        <button type="button" onClick={() => { editor.commands.focus(); onClose(); }} style={{ background: 'transparent', color: 'var(--text-dim)', border: '1px solid var(--border)', borderRadius: 6, padding: '8px 14px', fontSize: 13, fontWeight: 600, fontFamily: "'Outfit', sans-serif", cursor: 'pointer' }}>
          Cancel
        </button>
      </div>
      {problem && <div role="alert" style={{ flexBasis: '100%', fontSize: 12, color: 'var(--accent)' }}>{problem}</div>}
    </div>
  );
}

const EmailEditor = forwardRef<EmailEditorHandle, Props>(function EmailEditor({ onChange, onFiles, onPictureClick, canAddPicture, placeholder, extra }, ref) {
  const [open, setOpen] = useState<'link' | 'color' | null>(null);
  // The editor is made once; these keep its callbacks pointed at the latest props.
  const onChangeRef = useRef(onChange);
  const onFilesRef = useRef(onFiles);
  useEffect(() => { onChangeRef.current = onChange; onFilesRef.current = onFiles; });

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        codeBlock: false,
        code: false,
        horizontalRule: false,
        strike: false,
        link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: 'https', HTMLAttributes: { rel: null, target: null } },
      }),
      TextStyle,
      Color,
      EmailImage,
      Placeholder.configure({ placeholder: placeholder ?? '' }),
    ],
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Message' },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length === 0) return false;
        event.preventDefault();
        onFilesRef.current(files);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = Array.from((event as DragEvent).dataTransfer?.files ?? []);
        if (files.length === 0) return false;
        event.preventDefault();
        onFilesRef.current(files);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => onChangeRef.current(e.getJSON() as DocNode),
  });

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e?.isActive('bold') ?? false,
      italic: e?.isActive('italic') ?? false,
      underline: e?.isActive('underline') ?? false,
      link: e?.isActive('link') ?? false,
      bullets: e?.isActive('bulletList') ?? false,
      numbers: e?.isActive('orderedList') ?? false,
      color: (e?.getAttributes('textStyle').color as string | undefined) ?? null,
    }),
  });

  useImperativeHandle(ref, () => ({
    setFromLegacyText: (text) => { editor?.commands.setContent(legacyTextToHtml(text), { emitUpdate: true }); },
    clear: () => { editor?.commands.clearContent(true); },
    insertLink: (words, href) => {
      if (!editor) return;
      const atEmptyLine = editor.state.selection.$from.parent.content.size === 0;
      const link = { type: 'text', text: words, marks: [{ type: 'link', attrs: { href } }] };
      editor.chain().focus().insertContent(atEmptyLine ? link : { type: 'paragraph', content: [link] }).run();
    },
    insertImage: (cid, src) => {
      editor?.chain().focus().insertContent({ type: 'image', attrs: { src, cid } }).run();
    },
  }), [editor]);

  if (!editor) return null;
  const toggle = (which: 'link' | 'color') => setOpen((cur) => (cur === which ? null : which));

  return (
    <div className="gl-email-editor" style={{ border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface2)' }}>
      <style>{EDITOR_CSS}</style>
      <div role="toolbar" aria-label="Formatting" style={{ display: 'flex', alignItems: 'center', gap: 2, padding: 6, flexWrap: 'wrap', borderBottom: '1px solid var(--border)' }}>
        <Tool label="Bold" pressed={active?.bold} onClick={() => editor.chain().focus().toggleBold().run()}><strong>B</strong></Tool>
        <Tool label="Italic" pressed={active?.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><em style={{ fontFamily: 'Georgia, serif' }}>I</em></Tool>
        <Tool label="Underline" pressed={active?.underline} onClick={() => editor.chain().focus().toggleUnderline().run()}><span style={{ textDecoration: 'underline' }}>U</span></Tool>
        <Tool label="Text color" pressed={open === 'color'} onClick={() => toggle('color')}>
          <span style={{ borderBottom: `3px solid ${active?.color ?? 'var(--text)'}`, lineHeight: 1.1, padding: '0 2px' }}>A</span>
        </Tool>
        <span className="gl-email-sep" />
        <Tool label="Link" pressed={open === 'link' || active?.link} onClick={() => toggle('link')}>Link</Tool>
        <Tool label="Picture" disabled={!canAddPicture} onClick={onPictureClick}>Picture</Tool>
        <span className="gl-email-sep" />
        <Tool label="Bulleted list" pressed={active?.bullets} onClick={() => editor.chain().focus().toggleBulletList().run()}>• List</Tool>
        <Tool label="Numbered list" pressed={active?.numbers} onClick={() => editor.chain().focus().toggleOrderedList().run()}>1. List</Tool>
        <span className="gl-email-sep" />
        <Tool label="Insert the person's first name" onClick={() => editor.chain().focus().insertContent('{first_name}').run()}>First name</Tool>
        <Tool label="Remove formatting from the selected text" onClick={() => editor.chain().focus().unsetAllMarks().run()}>Clear formatting</Tool>
        {extra}
      </div>
      {open === 'color' && (
        <div role="group" aria-label="Text color" style={{ padding: 10, borderBottom: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {COLORS.map((c) => (
            <button
              key={c.name}
              type="button"
              title={c.name}
              aria-label={c.name}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (c.value) editor.chain().focus().setColor(c.value).run();
                else editor.chain().focus().unsetColor().run();
                setOpen(null);
              }}
              style={{ width: 26, height: 26, borderRadius: 13, cursor: 'pointer', background: c.value ?? '#1a1a1a', border: (active?.color ?? null) === c.value ? '3px solid var(--text)' : '2px solid var(--border)' }}
            />
          ))}
        </div>
      )}
      {open === 'link' && <LinkBox editor={editor} onClose={() => setOpen(null)} />}
      <div className="gl-email-paper" onClick={(e) => { if (e.target === e.currentTarget) editor.commands.focus('end'); }}>
        <EditorContent editor={editor} />
      </div>
    </div>
  );
});

export default EmailEditor;
