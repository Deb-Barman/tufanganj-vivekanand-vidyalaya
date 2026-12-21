import type { ContactDetails, ContactDraft } from "../../types/api";

/** "+919876543210" -> "+91 98765 43210" (other countries: grouped in threes after the country code). */
export function formatPhone(num: string): string {
  const m = /^\+91(\d{5})(\d{5})$/.exec(num);
  if (m) return `+91 ${m[1]} ${m[2]}`;
  const d = /^\+(\d{1,3})(\d{6,})$/.exec(num);
  if (d) return `+${d[1]} ${d[2].replace(/(\d{3})(?=\d)/g, "$1 ")}`;
  return num;
}

/** Link that opens the phone's dialler. Only digits and + are ever put in the link. */
export const telHref = (num: string) => `tel:${num.replace(/[^\d+]/g, "")}`;
/** Link that opens a WhatsApp chat (wa.me wants the number without +). */
export const waHref = (num: string) => `https://wa.me/${num.replace(/\D/g, "")}`;

export const primaryPhone = (c: Pick<ContactDetails, "phones">) => c.phones.find((p) => p.primary) ?? c.phones[0] ?? null;
export const primaryEmail = (c: Pick<ContactDetails, "emails">) => c.emails.find((e) => e.primary) ?? c.emails[0] ?? null;

export const draftFrom = (c: ContactDetails): ContactDraft => ({
  phones: c.phones.map((p) => ({ ...p })),
  emails: c.emails.map((e) => ({ ...e })),
  people: c.people.map((p) => ({ ...p })),
  date_of_birth: c.date_of_birth,
  blood_group: c.blood_group,
  address_line: c.address_line,
  town: c.town,
  district: c.district,
  state: c.state,
  pincode: c.pincode,
  preferred_contact: c.preferred_contact,
  best_time: c.best_time,
});

/** The same JSON with object keys in a fixed order, so two drafts that hold the same values always compare equal. */
const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;

export const sameDraft = (a: ContactDraft, b: ContactDraft) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/** How complete the private details are, 0-100, and what is still missing (a gentle nudge, never a requirement). */
export function contactStrength(c: ContactDraft, isStudent: boolean): { percent: number; missing: string[] } {
  const checks: [boolean, string][] = [
    [c.phones.length > 0, "a phone number"],
    [c.emails.length > 0, "an e-mail address"],
    [c.people.some((p) => p.emergency), "an emergency contact"],
    [!!c.address_line.trim() && !!c.pincode, "your address and PIN code"],
    [!!c.date_of_birth, "your date of birth"],
    [!!c.blood_group, "your blood group"],
    ...(isStudent ? ([[c.people.some((p) => p.relation === "Father" || p.relation === "Mother" || p.relation === "Guardian"), "a parent or guardian"]] as [boolean, string][]) : []),
  ];
  const done = checks.filter(([ok]) => ok).length;
  return { percent: Math.round((done / checks.length) * 100), missing: checks.filter(([ok]) => !ok).map(([, label]) => label) };
}

export const addressLine = (c: Pick<ContactDetails, "address_line" | "town" | "district" | "state" | "pincode">) =>
  [c.address_line, c.town, c.district, c.state, c.pincode].map((x) => x.trim()).filter(Boolean).join(", ");
