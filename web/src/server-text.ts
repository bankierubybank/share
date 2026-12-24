// The server answers errors in English (docs/API.md); this turns them into the page's language (0.12.17).
// Known messages get their own text; anything else is shown as is in English, and in Thai by its error code.
import { lang, t, type TKey } from "./i18n";

/** A message pattern → its text; capture groups fill `params` in order. */
const KNOWN: [RegExp, TKey, string[]?][] = [
  // the trip and who may do what
  [/^(target )?group is archived/, "srv.archived"],
  [/^this trip is archived/, "join.archived"],
  [/^(source |target )?group not found/, "group.gone"],
  [/^.+ is not in this trip; ask/, "srv.notMember"],
  [/^this trip is not deleted/, "srv.notDeleted"],
  [/^you can have at most \d+ trips/, "home.tripLimit"],
  [/^other people in .+ aren't in/, "move.othersLinked"],
  [/^other people are in this trip/, "srv.othersInTrip"],
  // people
  [/^(member not found|that person is not in this trip)/, "srv.personGone"],
  [/^that person is (already )?linked to someone else/, "srv.personLinked"],
  [/^someone else just claimed this trip/, "srv.claimed"],
  [/^that email is already linked/, "srv.emailTaken"],
  [/^(a member with that name already exists|someone in this trip already has that name)/, "srv.nameTaken"],
  [/^duplicate member name: (.+)$/, "srv.nameTwice", ["name"]],
  [/^at least one person must keep an email/, "srv.lastEmail"],
  [/^you're the only one who can open this trip/, "leave.last"],
  [/^(.+) has already joined with that email/, "srv.emailLocked", ["name"]],
  [/^(.+) has joined this trip; only they can change their PromptPay/, "srv.promptpayLocked", ["name"]],
  [/^this person has joined the trip/, "srv.personLocked"],
  [/^member is used by bills/, "srv.personUsed"],
  [/^(at most (\d+) members|target would exceed (\d+) members)/, "srv.tooManyPeople"],
  [/^email must be a valid/, "srv.emailInvalid"],
  [/^promptpay must be/, "srv.promptpayInvalid"],
  // bills and what hangs on them
  [/^(bill not found|no deleted bill)/, "srv.billGone"],
  [/^someone changed this bill/, "srv.billStale"],
  [/^someone in this bill was just removed/, "srv.personLeft"],
  [/^comment not found/, "srv.commentGone"],
  [/^comment is empty/, "srv.commentEmpty"],
  [/^comment must be at most (\d+)/, "srv.tooLong", ["max"]],
  [/^subgroup not found/, "srv.subgroupGone"],
  [/^category not found/, "srv.categoryGone"],
  [/^this trip already has a category/, "cat.taken"],
  [/^favourite not found/, "srv.favouriteGone"],
  [/^this trip already has a favourite/, "srv.favouriteTaken"],
  [/^no active recurring bill/, "srv.recurringGone"],
  [/^only the person who was paid can confirm/, "srv.notReceiver"],
  [/^only a payment can be confirmed/, "srv.notPayment"],
  [/^no receipt/, "srv.receiptGone"],
  [/^(receipt|image) must be at most 2 MB/, "srv.imageTooBig"],
  [/^(receipt must be a JPEG|send a JPEG|Content-Type must be image)/, "srv.imageType"],
  [/^couldn't read the receipt/, "srv.scanFailed"],
  [/^currencies differ \((\w+) vs (\w+)\)/, "srv.currenciesDiffer", ["from", "to"]],
  [/^source and target are the same group/, "move.thisGroup"],
  [/^(at most|would exceed) (\d+) /, "srv.limit"],
  // forms
  [/^endDate must be on or after/, "srv.endDate"],
  [/^budget must be/, "srv.budget"],
  [/ must be at most (\d+) characters/, "srv.tooLong", ["max"]],
  [/^startDate must be within/, "srv.repeatStart"],
  [/ (is not a valid date|must be YYYY-MM-DD)/, "srv.date"],
  [/^too many scans/, "srv.rateLimited"],
  [/^notifications are not set up/, "srv.pushOff"],
  [/^please try again/, "srv.tryAgain"],
];

const BY_CODE: Record<string, TKey> = {
  network: "srv.network",
  signed_out: "srv.signedOut",
  unauthorized: "srv.signedOut",
  not_member: "srv.notMember",
  not_found: "srv.notFound",
  archived: "srv.archived",
  validation: "srv.validation",
  conflict: "srv.tryAgain",
  stale: "srv.billStale",
  limit: "srv.limit",
  rate_limited: "srv.rateLimited",
  payload_too_large: "srv.tooBig",
  unsupported_media_type: "srv.imageType",
};

export function serverText(code: string, message: string): string {
  for (const [re, key, params] of KNOWN) {
    const m = re.exec(message);
    if (m) return t(key, params && Object.fromEntries(params.map((p, i) => [p, m[i + 1]])));
  }
  // The network and sign-in texts are the client's own; "internal error" says nothing to anyone.
  if (code === "network" || code === "signed_out") return t(BY_CODE[code]);
  if (code === "internal" || code === "http") return t("srv.internal");
  if (lang() === "en") return message.charAt(0).toUpperCase() + message.slice(1);
  return t(BY_CODE[code] ?? "common.somethingWrong");
}
