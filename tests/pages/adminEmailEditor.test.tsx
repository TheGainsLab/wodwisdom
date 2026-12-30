/**
 * The email composer's message box is a formatted editor (2026-12-30): what
 * is written is shown as it will arrive, formatting comes from buttons, and
 * a link is made with the Link button, not typed as a code.
 *  - the message goes to the send function as a document (body_doc), with
 *    the same words as old-style text (body) for a function not yet updated;
 *  - a saved draft opens with its links and bold already formatted;
 *  - everything that is not the subject or the message sits under "More
 *    options", whose closed line says what is switched on.
 * No email is sent here: the send function is a stand-in.
 * Run: npm run test:pages
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import AdminUserDetailPage from '../../src/pages/AdminUserDetailPage';
import { docPlainText, renderEmailDoc, type DocNode } from '../../supabase/functions/_shared/email-doc.ts';
import { openPage, expectNoCrash, USER } from './harness';

const MEMBER = '8b0e5c1e-1111-4111-8111-000000000042';
type Sent = { subject?: string; body?: string; body_doc?: DocNode; include_cta?: boolean; attachments?: unknown[]; template_key?: string };
const openMember = (sent: Sent[], path = `/admin/users/${MEMBER}`) => openPage({
  data: {
    userId: USER,
    tables: { profiles: [{ id: USER, role: 'admin' }], email_sends: [] },
    rpc: {
      admin_user_detail: { profile: { id: MEMBER, email: 'sam@example.com', full_name: 'Sam Rivera', role: 'user', signup_date: '2026-12-01T00:00:00Z' } },
      admin_user_email_opt_out: false,
    },
    functions: { 'admin-send-email': (body: unknown) => { sent.push(body as Sent); return { ok: true }; } },
  },
  path, route: '/admin/users/:id', element: (s) => <AdminUserDetailPage session={s} />,
});
type Page = Awaited<ReturnType<typeof openMember>>;
const send = async (page: Page, sent: Sent[]) => {
  fireEvent.click(page.getByText('Send →'));
  fireEvent.click(page.getByText('Confirm Send'));
  await waitFor(() => expect(sent.length).toBe(1));
};
const html = (doc: DocNode) => renderEmailDoc(doc, { firstName: 'Sam' }).join('');

describe('Admin: the formatted email editor', () => {
  it('has no box of typed codes: a toolbar, and the message shown as the email', async () => {
    const page = await openMember([]);
    await waitFor(() => expect(page.getByText('Send →')).toBeTruthy());
    expectNoCrash(page);
    expect(page.container.querySelector('textarea')).toBeNull();
    expect(page.queryByText(/\*\*bold\*\*/)).toBeNull();
    for (const name of ['Bold', 'Italic', 'Underline', 'Text color', 'Link', 'Picture', 'Bulleted list', 'Numbered list']) {
      expect(page.getByLabelText(name, { selector: 'button' })).toBeTruthy();
    }
    expect(page.getByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(page.getByText(/The email arrives looking like this/)).toBeTruthy();
  });

  it('will not send an empty message', async () => {
    const sent: Sent[] = [];
    const page = await openMember(sent);
    await waitFor(() => expect(page.getByText('Send →')).toBeTruthy());
    fireEvent.change(page.getByPlaceholderText('Just checking in'), { target: { value: 'Hello' } });
    fireEvent.click(page.getByText('Send →'));
    expect(page.getByText('Message body is required')).toBeTruthy();
    expect(page.queryByText('Confirm Send')).toBeNull();
    expect(sent.length).toBe(0);
  });

  it('makes a link from the Link button, adding https:// when it was left off', async () => {
    const sent: Sent[] = [];
    const page = await openMember(sent);
    await waitFor(() => expect(page.getByText('Send →')).toBeTruthy());
    fireEvent.change(page.getByPlaceholderText('Just checking in'), { target: { value: 'Hello' } });

    fireEvent.click(page.getByLabelText('Link', { selector: 'button' }));
    fireEvent.click(page.getByText('Add link'));
    expect(page.getByText(/Enter a web address/)).toBeTruthy();
    fireEvent.change(page.getByLabelText('Words to show'), { target: { value: 'See the plans' } });
    fireEvent.change(page.getByLabelText('Web address'), { target: { value: 'thegainslab.com/pricing' } });
    fireEvent.click(page.getByText('Add link'));
    expect(page.queryByLabelText('Web address')).toBeNull();

    await send(page, sent);
    expect(html(sent[0].body_doc!)).toContain('<a href="https://thegainslab.com/pricing" style="color: #0074d4; text-decoration: underline;">See the plans</a>');
    // The same words as old-style text, for a send function not yet updated.
    expect(sent[0].body).toBe('[See the plans](https://thegainslab.com/pricing)');
    // After a send the box is empty again.
    await waitFor(() => expect(page.getByRole('textbox', { name: 'Message' }).textContent).toBe(''));
  });

  it('opens a saved draft with its links and bold already formatted', async () => {
    const sent: Sent[] = [];
    const page = await openMember(sent);
    await waitFor(() => expect(page.getByText('Send →')).toBeTruthy());
    fireEvent.click(page.getByText('Load draft: Eval → Program pitch'));

    const box = page.getByRole('textbox', { name: 'Message' });
    expect(box.textContent).not.toContain('](http');
    expect(box.textContent).not.toContain('**');
    expect(box.querySelector('a[href="https://www.thegainslab.com/checkout?plan=programming"]')?.textContent).toBe('Get AI Programming →');
    expect(box.querySelector('strong')?.textContent).toBe('All Access');

    await send(page, sent);
    expect(sent[0].subject).toBe('What an AI Coach Does With Your Evaluation');
    const text = docPlainText(sent[0].body_doc!);
    expect(text).toContain('Hey {first_name},');
    expect(text).toContain('{eval_headline}');
    expect(html(sent[0].body_doc!)).toContain('<strong>All Access</strong>');
    expect(sent[0].body).toContain('[Get AI Programming →](https://www.thegainslab.com/checkout?plan=programming)');
    expect(sent[0].body).toContain('**All Access**');
  });

  it('keeps the rest under More options, and its closed line says what is switched on', async () => {
    const page = await openMember([], `/admin/users/${MEMBER}?outreach=1`);
    await waitFor(() => expect(page.getByText('Send →')).toBeTruthy());
    const more = page.container.querySelector('details')!;
    expect(more.open).toBe(false);
    const summary = more.querySelector('summary')!;
    expect(summary.textContent).toContain('More options');
    expect(summary.textContent).toContain('Counts as outreach');
    for (const inside of ['Template', 'Load draft: Checkout abandoner', 'Count as outreach', 'Include their evaluation']) {
      expect(more.contains(page.getByText(inside))).toBe(true);
    }
    // The subject and the message come before it.
    expect(more.compareDocumentPosition(page.getByRole('textbox', { name: 'Message' })) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();

    // A draft switches the closing line on: that is said too.
    fireEvent.click(page.getByText('Load draft: Eval → Program pitch'));
    expect(summary.textContent).toContain('“Not ready?” closer added');
    fireEvent.change(more.querySelector('select')!, { target: { value: 'welcome_back' } });
    expect(summary.textContent).toContain('Welcome Back template');
    expect(summary.textContent).not.toContain('closer added');
  });
});
