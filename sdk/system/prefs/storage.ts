/**
 * App-accessible local storage and persisted settings helpers.
 *
 * @wren-hidden
 */

export {
  readLocalStorage,
  writeLocalStorage,
  removeLocalStorage,
  readLocalStorageResult,
  readLocalStoragePrefix,
  readSetting,
  writeSetting,
} from "../../platform/storage.ts";
