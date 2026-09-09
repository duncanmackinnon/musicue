import path from "node:path";
import { pathToFileURL } from "node:url";

export function toFileImportSpecifier(filePath) {
  return pathToFileURL(path.resolve(filePath)).href;
}
