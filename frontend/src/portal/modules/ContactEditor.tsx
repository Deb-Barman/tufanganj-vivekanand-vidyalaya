import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import type { ContactDetails, ContactDraft, ContactEmail, ContactPerson, ContactPhone, EmailLabel, PhoneLabel, Relation } from "../../types/api";
import { draftFrom, sameDraft } from "../ui/contactFormat";
import { DateField, Icon, Segmented, Select, errText, useUI } from "../ui/kitExports";
import "./contacts.css";

const PHONE_LABELS: PhoneLabel[] = ["Mobile", "WhatsApp", "Home", "Work", "Other"];
const EMAIL_LABELS: EmailLabel[] = ["Personal", "School", "Parent", "Other"];
const RELATIONS: Relation[] = ["Father", "Mother", "Guardian", "Brother", "Sister", "Grandparent", "Uncle", "Aunt", "Spouse", "Friend", "Other"];
const BLOOD = ["", "A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
export const MAX_PHONES = 5;
export const MAX_EMAILS = 5;
export const MAX_PEOPLE = 6;

type K<T> = T & { _k: number };

let keySeq = 0;
/** Gives every row a stable key so removing a middle row never shuffles what the person typed. */
function useKeyed<T extends object>(initial: T[]) {
  const [rows, setRows] = useState<K<T>[]>(() => initial.map((r) => ({ ...r, _k: ++keySeq })));
  return { rows, setRows, add: (row: T) => setRows((r) => [...r, { ...row, _k: ++keySeq }]) };
}
const strip = <T extends { _k: number }>(rows: T[]): Omit<T, "_k">[] => rows.map(({ _k: _unused, ...rest }) => rest);

/** A soft hint while typing; the server is the real judge and explains exactly what is wrong. */
const phoneHint = (v: string) => {
  const d = v.replace(/\D/g, "");
  return v.trim() !== "" && d.length < 8 ? "Looks too short" : "";
};

type Rest = Omit<ContactDraft, "phones" | "emails" | "people">;

export function ContactEditor({ value, isStudent, onSave, onDirtyChange, stickyBar = false }: {
  value: ContactDetails;
  isStudent: boolean;
  onSave: (draft: ContactDraft) => Promise<void>;
  /** Lets the page show an "unsaved" dot on its tab. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Keep the Save bar floating at the bottom of the page (not inside a pop-up). */
  stickyBar?: boolean;
}) {
  const { toast } = useUI();
  const initial = useMemo(() => draftFrom(value), [value]);
  const phones = useKeyed<ContactPhone>(initial.phones);
  const emails = useKeyed<ContactEmail>(initial.emails);
  const people = useKeyed<ContactPerson>(initial.people);
  const [rest, setRest] = useState<Rest>(() => {
    const { phones: _p, emails: _e, people: _o, ...others } = initial;
    return others;
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const draft: ContactDraft = {
    ...rest,
    phones: strip(phones.rows) as ContactPhone[],
    emails: strip(emails.rows) as ContactEmail[],
    people: strip(people.rows) as ContactPerson[],
  };
  const dirty = !sameDraft(draft, initial);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const setPhone = (k: number, patch: Partial<ContactPhone>) => phones.setRows((r) => r.map((x) => (x._k === k ? { ...x, ...patch } : x)));
  const setEmail = (k: number, patch: Partial<ContactEmail>) => emails.setRows((r) => r.map((x) => (x._k === k ? { ...x, ...patch } : x)));
  const setPerson = (k: number, patch: Partial<ContactPerson>) => people.setRows((r) => r.map((x) => (x._k === k ? { ...x, ...patch } : x)));
  const makeMain = <T extends { primary: boolean; _k: number }>(set: (fn: (r: T[]) => T[]) => void, k: number) => set((r) => r.map((x) => ({ ...x, primary: x._k === k })));
  const removeRow = <T extends { _k: number; primary?: boolean }>(set: (fn: (r: T[]) => T[]) => void, k: number) =>
    set((r) => {
      const left = r.filter((x) => x._k !== k);
      return left.length > 0 && !left.some((x) => x.primary) && "primary" in left[0] ? left.map((x, i) => ({ ...x, primary: i === 0 })) : left;
    });
  const field = <F extends keyof Rest>(name: F, v: Rest[F]) => setRest((s) => ({ ...s, [name]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (err) {
      const msg = errText(err, "Could not save. Please try again.");
      setError(msg);
      toast("error", msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="ce" onSubmit={submit} noValidate>
      {/* ── phones ── */}
      <section className="ce-sec">
        <header className="ce-head"><h3><Icon name="phone" size={17} /> Phone numbers</h3><small>Add every number the school can reach you on, up to {MAX_PHONES}. Mark one as the main number.</small></header>
        <ul className="ce-rows">
          {phones.rows.map((p, i) => (
            <li className="ce-row" key={p._k}>
              <Select aria-label={`Phone ${i + 1} type`} value={p.label} onChange={(e) => setPhone(p._k, { label: e.target.value as PhoneLabel, ...(e.target.value === "WhatsApp" ? { whatsapp: true } : {}) })} style={{ minWidth: 118 }}>
                {PHONE_LABELS.map((l) => <option key={l} value={l}>{l}</option>)}
              </Select>
              <div className="ce-input">
                <input type="tel" inputMode="tel" autoComplete="off" placeholder="98765 43210" value={p.number} maxLength={20} onChange={(e) => setPhone(p._k, { number: e.target.value })} aria-label={`Phone number ${i + 1}`} aria-invalid={!!phoneHint(p.number)} />
                {phoneHint(p.number) && <small className="ce-hint">{phoneHint(p.number)}</small>}
              </div>
              <label className={`ce-tick${p.whatsapp ? " on" : ""}`} title="This number is on WhatsApp"><input type="checkbox" checked={p.whatsapp} onChange={(e) => setPhone(p._k, { whatsapp: e.target.checked })} /> WhatsApp</label>
              <label className={`ce-main${p.primary ? " on" : ""}`}><input type="radio" name="primary-phone" checked={p.primary} onChange={() => makeMain(phones.setRows, p._k)} aria-label={`Make phone ${i + 1} the main number`} /> Main</label>
              <button type="button" className="icon-btn danger" onClick={() => removeRow(phones.setRows, p._k)} aria-label={`Remove phone ${i + 1}`}><Icon name="trash" size={16} /></button>
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-outline btn-sm ce-add" disabled={phones.rows.length >= MAX_PHONES} onClick={() => phones.add({ label: "Mobile", number: "", primary: phones.rows.length === 0, whatsapp: false })}><Icon name="plus" size={15} /> Add a phone number</button>
      </section>

      {/* ── e-mails ── */}
      <section className="ce-sec">
        <header className="ce-head"><h3><Icon name="mail" size={17} /> E-mail addresses</h3><small>Up to {MAX_EMAILS}. The main one is used for school messages.</small></header>
        <ul className="ce-rows">
          {emails.rows.map((m, i) => (
            <li className="ce-row" key={m._k}>
              <Select aria-label={`E-mail ${i + 1} type`} value={m.label} onChange={(e) => setEmail(m._k, { label: e.target.value as EmailLabel })} style={{ minWidth: 118 }}>
                {EMAIL_LABELS.map((l) => <option key={l} value={l}>{l}</option>)}
              </Select>
              <div className="ce-input"><input type="email" inputMode="email" autoComplete="off" placeholder="name@example.com" value={m.email} maxLength={254} onChange={(e) => setEmail(m._k, { email: e.target.value })} aria-label={`E-mail address ${i + 1}`} /></div>
              <label className={`ce-main${m.primary ? " on" : ""}`}><input type="radio" name="primary-email" checked={m.primary} onChange={() => makeMain(emails.setRows, m._k)} aria-label={`Make e-mail ${i + 1} the main address`} /> Main</label>
              <button type="button" className="icon-btn danger" onClick={() => removeRow(emails.setRows, m._k)} aria-label={`Remove e-mail ${i + 1}`}><Icon name="trash" size={16} /></button>
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-outline btn-sm ce-add" disabled={emails.rows.length >= MAX_EMAILS} onClick={() => emails.add({ label: "Personal", email: "", primary: emails.rows.length === 0 })}><Icon name="plus" size={15} /> Add an e-mail address</button>
      </section>

      {/* ── family & emergency ── */}
      <section className="ce-sec">
        <header className="ce-head"><h3><Icon name="heart" size={17} /> {isStudent ? "Parents, guardians & emergency contacts" : "Family & emergency contacts"}</h3><small>Who should the school call if needed? Up to {MAX_PEOPLE} people.</small></header>
        <ul className="ce-rows">
          {people.rows.map((p, i) => (
            <li className="ce-row ce-person" key={p._k}>
              <div className="ce-input"><input placeholder="Full name" value={p.name} maxLength={80} onChange={(e) => setPerson(p._k, { name: e.target.value })} aria-label={`Contact ${i + 1} name`} /></div>
              <Select aria-label={`Contact ${i + 1} relation`} value={p.relation} onChange={(e) => setPerson(p._k, { relation: e.target.value as Relation })} style={{ minWidth: 126 }}>
                {RELATIONS.map((l) => <option key={l} value={l}>{l}</option>)}
              </Select>
              <div className="ce-input"><input type="tel" inputMode="tel" placeholder="Phone" value={p.phone} maxLength={20} onChange={(e) => setPerson(p._k, { phone: e.target.value })} aria-label={`Contact ${i + 1} phone`} aria-invalid={!!phoneHint(p.phone)} /></div>
              <label className={`ce-tick${p.emergency ? " on" : ""}`}><input type="checkbox" checked={p.emergency} onChange={(e) => setPerson(p._k, { emergency: e.target.checked })} /> Emergency</label>
              <button type="button" className="icon-btn danger" onClick={() => people.setRows((r) => r.filter((x) => x._k !== p._k))} aria-label={`Remove contact ${i + 1}`}><Icon name="trash" size={16} /></button>
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-outline btn-sm ce-add" disabled={people.rows.length >= MAX_PEOPLE} onClick={() => people.add({ name: "", relation: people.rows.length === 0 && isStudent ? "Father" : "Other", phone: "", emergency: people.rows.length === 0 })}><Icon name="plus" size={15} /> Add a person</button>
      </section>

      {/* ── about you ── */}
      <section className="ce-sec">
        <header className="ce-head"><h3><Icon name="mapPin" size={17} /> Address & personal details</h3><small>Optional. Kept private — see who can read it below.</small></header>
        <div className="ce-grid">
          <div className="form-field ce-wide"><label htmlFor="ceAddr">Address</label><input id="ceAddr" value={rest.address_line} maxLength={200} placeholder="House / ward, street" onChange={(e) => field("address_line", e.target.value)} /></div>
          <div className="form-field"><label htmlFor="ceTown">Town / village</label><input id="ceTown" value={rest.town} maxLength={80} onChange={(e) => field("town", e.target.value)} /></div>
          <div className="form-field"><label htmlFor="ceDist">District</label><input id="ceDist" value={rest.district} maxLength={60} onChange={(e) => field("district", e.target.value)} /></div>
          <div className="form-field"><label htmlFor="ceState">State</label><input id="ceState" value={rest.state} maxLength={60} onChange={(e) => field("state", e.target.value)} /></div>
          <div className="form-field"><label htmlFor="cePin">PIN code</label><input id="cePin" inputMode="numeric" value={rest.pincode} maxLength={6} placeholder="736159" onChange={(e) => field("pincode", e.target.value.replace(/\D/g, ""))} /></div>
          <div className="form-field"><label htmlFor="ceDob">Date of birth</label><DateField id="ceDob" value={rest.date_of_birth ?? ""} onChange={(v) => field("date_of_birth", v || null)} max={new Date().toLocaleDateString("en-CA")} placeholder="Select date" /></div>
          <div className="form-field"><label htmlFor="ceBlood">Blood group</label>
            <Select id="ceBlood" value={rest.blood_group} onChange={(e) => field("blood_group", e.target.value)}>{BLOOD.map((b) => <option key={b} value={b}>{b || "Not shared"}</option>)}</Select>
          </div>
          <div className="form-field"><label htmlFor="ceBest">Best time to reach you</label><input id="ceBest" value={rest.best_time} maxLength={80} placeholder="e.g. after 5 pm" onChange={(e) => field("best_time", e.target.value)} /></div>
          <div className="form-field ce-wide"><label>How should the school reach you first?</label>
            <Segmented value={rest.preferred_contact || "none"} onChange={(v) => field("preferred_contact", (v === "none" ? "" : v) as ContactDraft["preferred_contact"])} options={[{ value: "none", label: "No preference" }, { value: "call", label: "Call" }, { value: "whatsapp", label: "WhatsApp" }, { value: "email", label: "E-mail" }]} />
          </div>
        </div>
      </section>

      {error && <p className="ce-error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
      <div className={`ce-bar${stickyBar ? " is-sticky" : ""}`} role="group" aria-label="Save contact details">
        <span className="ce-bar-text">{dirty ? "You have unsaved changes." : "All changes saved."}</span>
        <button type="submit" className="btn btn-primary btn-sm" disabled={!dirty || saving}>{saving ? "Saving…" : "Save contact details"}</button>
      </div>
    </form>
  );
}
