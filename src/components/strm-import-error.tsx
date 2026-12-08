import { getTranslations } from "next-intl/server";
import { importFailed, importTimedOut, invalidImport, removedBeforeImport } from "@/lib/strm-import";

const reasons = new Map<string, string>([
  [removedBeforeImport, "strmRemovedBeforeImport"],
  [invalidImport, "strmInvalidImport"],
  [importTimedOut, "strmImportTimedOut"],
  [importFailed, "strmImportFailed"],
]);

export async function StrmImportError({ reason }: { reason: string }) {
  const key = reasons.get(reason);
  if (!key) return reason;
  const t = await getTranslations("Requests");
  return t(key);
}
