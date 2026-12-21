import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/AuthContext";
import type { ContactDetails, ContactDirectory, ContactDraft } from "../../types/api";
import { addressLine, formatPhone, primaryEmail, primaryPhone, telHref, waHref } from "../ui/contactFormat";
import { PageLoading } from "../ui/PageLoading";
import { useRefData } from "../ui/useRefData";
import { Avatar, EmptyState, Icon, Modal, PageHeader, Segmented, Select, Skeleton, StatusPill, classLabel, errText, fmtDate, useDebounced, useUI } from "../ui/kitExports";
import { ContactEditor } from "./ContactEditor";
import "./contacts.css";

const PAGE = 60;
type Who = "student" | "teacher";

async function copy(text: string, toast: ReturnType<typeof useUI>["toast"], what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast("success", `${what} copied.`);
  } catch {
    toast("error", "Could not copy — select the text and copy it by hand.");
  }
}

const roleLine = (c: ContactDetails) =>
  c.role === "STUDENT" ? `${c.school_record.class_label ?? "No class yet"}${c.school_record.roll_number ? ` · Roll ${c.school_record.roll_number}` : ""}` : c.school_record.department || "Teacher";

/* ═════════════════════════════ directory ═════════════════════════════ */

export function ContactsModule() {
  const { user } = useAuth();
  const { toast } = useUI();
  const ref = useRefData();
  const isAdmin = user?.role === "SUPER_ADMIN";

  const [who, setWho] = useState<Who>("student");
  const [classId, setClassId] = useState("");
  const [search, setSearch] = useState("");
  const q = useDebounced(search);
  const [items, setItems] = useState<ContactDetails[] | null>(null);
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);
  const [summary, setSummary] = useState({ no_phone: 0, no_email: 0 });
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<ContactDetails | null>(null);
  const [tick, setTick] = useState(0);

  const sessions = ref?.sessions ?? [];
  const currentSession = sessions.find((s) => s.is_current) ?? sessions[0];
  const classes = useMemo(() => (ref?.classes ?? []).filter((c) => !currentSession || c.session === currentSession.id), [ref, currentSession]);

  const url = useCallback(
    (p: number) => {
      const params = new URLSearchParams({ role: who, page: String(p), page_size: String(PAGE) });
      if (who === "student" && classId) params.set("school_class", classId);
      if (q.trim()) params.set("search", q.trim());
      return `/auth/contacts/?${params.toString()}`;
    },
    [who, classId, q],
  );

  useEffect(() => {
    let alive = true;
    api.get<ContactDirectory>(url(1)).then(
      (d) => {
        if (!alive) return;
        setItems(d.results);
        setCount(d.count);
        setPage(1);
        setSummary(d.summary);
        setError(null);
      },
      (e) => alive && setError(errText(e, "Could not load contacts.")),
    );
    return () => {
      alive = false;
    };
  }, [url, tick]);

  const reset = () => {
    setItems(null);
    setError(null);
  };
  const loadMore = async () => {
    setMore(true);
    try {
      const d = await api.get<ContactDirectory>(url(page + 1));
      setItems((p) => [...(p ?? []), ...d.results]);
      setPage(page + 1);
    } catch (e) {
      toast("error", errText(e, "Could not load more."));
    } finally {
      setMore(false);
    }
  };

  const replaceOne = (c: ContactDetails) => {
    setItems((p) => p?.map((x) => (x.user_id === c.user_id ? c : x)) ?? p);
    setOpen(c);
  };

  if (!ref) return <PageLoading icon="phone" title="Contacts" sub="Private phone numbers and e-mails" variant="cards" rows={4} />;

  const copyNumbers = () => {
    const lines = (items ?? []).map((c) => ({ c, p: primaryPhone(c) })).filter((x) => x.p).map(({ c, p }) => `${c.full_name}: ${formatPhone(p!.number)}`);
    if (lines.length === 0) return toast("error", "No phone numbers in this list.");
    copy(lines.join("\n"), toast, `${lines.length} number${lines.length === 1 ? "" : "s"}`);
  };

  return (
    <>
      <PageHeader icon="phone" title="Contacts" sub="Phone numbers, e-mails and addresses of students and teachers — private to teachers and the Super Admin." />
      <p className="cd-privacy"><Icon name="shield" size={16} /> <span><b>Private.</b> Only teachers and the Super Admin can see this page. Please do not share or photograph these details outside the school.</span></p>

      <div className="toolbar">
        <Segmented<Who> value={who} onChange={(v) => { reset(); setWho(v); setClassId(""); }} options={[{ value: "student", label: "Students" }, { value: "teacher", label: "Teachers" }]} />
        {who === "student" && (
          <Select aria-label="Class" value={classId} onChange={(e) => { reset(); setClassId(e.target.value); }} style={{ minWidth: 190 }}>
            <option value="">All classes</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{classLabel(c, sessions)}</option>)}
          </Select>
        )}
        <div className="search-box grow"><Icon name="search" size={18} /><input value={search} onChange={(e) => { reset(); setSearch(e.target.value); }} placeholder={who === "student" ? "Search name, username or roll number" : "Search name or username"} aria-label="Search contacts" /></div>
        <button type="button" className="btn btn-outline btn-sm" onClick={copyNumbers} disabled={!items?.length}><Icon name="copy" size={15} /> Copy numbers</button>
      </div>

      {items && (summary.no_phone > 0 || summary.no_email > 0) && (
        <div className="cd-gaps" role="status">
          {summary.no_phone > 0 && <StatusPill tone="warn">{summary.no_phone} without a phone number</StatusPill>}
          {summary.no_email > 0 && <StatusPill tone="muted">{summary.no_email} without an e-mail</StatusPill>}
        </div>
      )}

      {error ? (
        <EmptyState icon="alert" title="Could not load contacts" text={error} action={<button type="button" className="btn btn-outline btn-sm" onClick={() => { reset(); setTick((t) => t + 1); }}><Icon name="refresh" size={15} /> Try again</button>} />
      ) : items === null ? (
        <Skeleton variant="cards" rows={4} />
      ) : items.length === 0 ? (
        <EmptyState icon="users" title="No one found" text={q.trim() ? "Try a different spelling." : who === "student" ? "No students in this class yet." : "No teacher accounts yet."} />
      ) : (
        <>
          <ul className="cd-list">
            {items.map((c) => {
              const ph = primaryPhone(c);
              const em = primaryEmail(c);
              return (
                <li key={c.user_id}>
                  <article className="cd-card" onClick={() => setOpen(c)}>
                    <Avatar name={c.full_name} size={46} />
                    <div className="cd-main">
                      <button type="button" className="cd-name" onClick={(e) => { e.stopPropagation(); setOpen(c); }} aria-label={`Open contact details of ${c.full_name}`}>{c.full_name}</button>
                      <span className="cd-sub">{roleLine(c)}</span>
                      <div className="cd-links" onClick={(e) => e.stopPropagation()}>
                        {ph ? (
                          <>
                            <a className="cd-chip" href={telHref(ph.number)} aria-label={`Call ${c.full_name}`}><Icon name="phone" size={14} /> {formatPhone(ph.number)}</a>
                            {(ph.whatsapp || c.preferred_contact === "whatsapp") && <a className="cd-chip cd-wa" href={waHref(ph.number)} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${c.full_name}`}>WhatsApp</a>}
                          </>
                        ) : <span className="cd-chip cd-none"><Icon name="alert" size={14} /> No phone</span>}
                        {em && <a className="cd-chip" href={`mailto:${em.email}`} aria-label={`E-mail ${c.full_name}`}><Icon name="mail" size={14} /> {em.email}</a>}
                      </div>
                    </div>
                    <span className="cd-more" aria-hidden="true">{c.phones.length + c.emails.length > 2 ? `+${c.phones.length + c.emails.length - 2} more` : ""}<Icon name="chevronRight" size={18} /></span>
                  </article>
                </li>
              );
            })}
          </ul>
          {items.length < count && (
            <div className="cd-foot"><button type="button" className="btn btn-outline btn-sm" onClick={loadMore} disabled={more}>{more ? "Loading…" : `Show more (${count - items.length} left)`}</button></div>
          )}
        </>
      )}

      <ContactModal contact={open} canEdit={isAdmin} onClose={() => setOpen(null)} onSaved={replaceOne} />
    </>
  );
}

/* ═════════════════════════════ one person ═════════════════════════════ */

function ContactModal({ contact, canEdit, onClose, onSaved }: { contact: ContactDetails | null; canEdit: boolean; onClose: () => void; onSaved: (c: ContactDetails) => void }) {
  const { toast } = useUI();
  // Remember WHO is being edited, so opening another person always starts in the read-only view.
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = contact !== null && editingId === contact.user_id;
  const setEditing = (on: boolean) => setEditingId(on && contact ? contact.user_id : null);

  const save = async (d: ContactDraft) => {
    const updated = await api.patch<ContactDetails>(`/auth/contacts/${contact!.user_id}/`, d);
    toast("success", `${updated.full_name}'s contact details saved.`);
    setEditing(false);
    onSaved(updated);
  };

  return (
    <Modal
      open={contact !== null}
      title={contact ? (editing ? `Edit details — ${contact.full_name}` : contact.full_name) : ""}
      size="lg"
      onClose={onClose}
      footer={contact && !editing && canEdit ? <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing(true)}><Icon name="edit" size={15} /> Edit details</button> : undefined}
    >
      {contact && (editing ? (
        <>
          <p className="cd-privacy"><Icon name="shield" size={16} /> <span>You are changing this person's details as the Super Admin. Their profile will show that the school office updated them.</span></p>
          <ContactEditor key={contact.user_id + (contact.updated_at ?? "")} value={contact} isStudent={contact.role === "STUDENT"} onSave={save} />
        </>
      ) : <ContactView c={contact} />)}
    </Modal>
  );
}

export function ContactView({ c }: { c: ContactDetails }) {
  const { toast } = useUI();
  const addr = addressLine(c);
  const rec = c.school_record;
  const reach = c.preferred_contact === "call" ? "Prefers a phone call" : c.preferred_contact === "whatsapp" ? "Prefers WhatsApp" : c.preferred_contact === "email" ? "Prefers e-mail" : "";

  return (
    <div className="cv">
      <div className="cv-top">
        <Avatar name={c.full_name} size={56} />
        <div><strong>{c.full_name}</strong><span>{roleLine(c)} · @{c.username}</span>{(reach || c.best_time) && <span className="cv-reach">{[reach, c.best_time && `Best time: ${c.best_time}`].filter(Boolean).join(" · ")}</span>}</div>
      </div>

      <section className="cv-sec">
        <h4><Icon name="phone" size={15} /> Phone numbers</h4>
        {c.phones.length === 0 ? <p className="cv-empty">No phone number on file.</p> : (
          <ul className="cv-list">
            {c.phones.map((p) => (
              <li key={p.number}>
                <span className="cv-val"><b>{formatPhone(p.number)}</b><small>{p.label}{p.primary ? " · main" : ""}{p.whatsapp && p.label !== "WhatsApp" ? " · WhatsApp" : ""}</small></span>
                <span className="cv-acts">
                  <a className="btn btn-outline btn-sm" href={telHref(p.number)}><Icon name="phone" size={14} /> Call</a>
                  <a className="btn btn-outline btn-sm" href={waHref(p.number)} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                  <button type="button" className="icon-btn" onClick={() => copy(p.number, toast, "Number")} aria-label={`Copy ${formatPhone(p.number)}`}><Icon name="copy" size={15} /></button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="cv-sec">
        <h4><Icon name="mail" size={15} /> E-mail addresses</h4>
        {c.emails.length === 0 ? <p className="cv-empty">No e-mail address on file.</p> : (
          <ul className="cv-list">
            {c.emails.map((m) => (
              <li key={m.email}>
                <span className="cv-val"><b>{m.email}</b><small>{m.label}{m.primary ? " · main" : ""}</small></span>
                <span className="cv-acts">
                  <a className="btn btn-outline btn-sm" href={`mailto:${m.email}`}><Icon name="mail" size={14} /> Write</a>
                  <button type="button" className="icon-btn" onClick={() => copy(m.email, toast, "E-mail")} aria-label={`Copy ${m.email}`}><Icon name="copy" size={15} /></button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="cv-sec">
        <h4><Icon name="heart" size={15} /> Family & emergency contacts</h4>
        {c.people.length === 0 && !rec.guardian_name && !rec.guardian_contact ? <p className="cv-empty">None added yet.</p> : (
          <ul className="cv-list">
            {c.people.map((p) => (
              <li key={`${p.name}-${p.phone}`}>
                <span className="cv-val"><b>{p.name}</b><small>{p.relation}{p.emergency ? " · emergency contact" : ""} · {formatPhone(p.phone)}</small></span>
                <span className="cv-acts">
                  <a className="btn btn-outline btn-sm" href={telHref(p.phone)}><Icon name="phone" size={14} /> Call</a>
                  <a className="btn btn-outline btn-sm" href={waHref(p.phone)} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                </span>
              </li>
            ))}
            {(rec.guardian_name || rec.guardian_contact) && (
              <li className="cv-office">
                <span className="cv-val"><b>{rec.guardian_name || "Guardian"}</b><small>On the school's admission record{rec.guardian_contact ? ` · ${rec.guardian_contact}` : ""}</small></span>
                {rec.guardian_contact && <span className="cv-acts"><a className="btn btn-outline btn-sm" href={telHref(rec.guardian_contact)}><Icon name="phone" size={14} /> Call</a></span>}
              </li>
            )}
          </ul>
        )}
      </section>

      <section className="cv-sec">
        <h4><Icon name="mapPin" size={15} /> Address & personal</h4>
        <dl className="cv-dl">
          <div><dt>Address</dt><dd>{addr || "—"}</dd></div>
          <div><dt>Date of birth</dt><dd>{c.date_of_birth ? fmtDate(c.date_of_birth) : "—"}</dd></div>
          <div><dt>Blood group</dt><dd>{c.blood_group || "—"}</dd></div>
        </dl>
      </section>

      <p className="cv-foot"><Icon name="shield" size={14} /> {c.updated_at ? <>Last updated {fmtDate(c.updated_at)}{c.updated_by_office ? " by the school office" : c.updated_by_name ? " by the person themselves" : ""}.</> : "Nothing saved by the person yet — numbers shown come from the school's record."}</p>
    </div>
  );
}
