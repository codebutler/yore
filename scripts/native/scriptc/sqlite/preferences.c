/* Static SQLite boundary for the native preference record store. All text is
 * length-delimited, including callback output; SQLite never owns script memory.
 * Each connection is confined to the script thread that opened it. */
#include <sqlite3.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <limits.h>

static _Thread_local char last_error[1024];
static int fail(const char *message) {
  snprintf(last_error, sizeof(last_error), "%s", message);
  return -1;
}
static int checked(sqlite3 *db, int code) {
  return code == SQLITE_OK ? 0 : fail(sqlite3_errmsg(db));
}
uint32_t ypref_error_length(void) { return (uint32_t)strlen(last_error); }
void ypref_error_copy(uint8_t *out, size_t size) {
  size_t length = strlen(last_error);
  if (size >= length) memcpy(out, last_error, length);
}
static int exec(sqlite3 *db, const char *sql) {
  return checked(db, sqlite3_exec(db, sql, NULL, NULL, NULL));
}
void *ypref_open(const uint8_t *path, size_t length) {
  if (!length || length > INT_MAX || memchr(path, 0, length)) {
    fail("Invalid preference database path");
    return NULL;
  }
  char *name = malloc(length + 1);
  if (!name) { fail("Out of memory"); return NULL; }
  memcpy(name, path, length);
  name[length] = 0;
  sqlite3 *db = NULL;
  int code = sqlite3_open_v2(name, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX, NULL);
  free(name);
  if (code != SQLITE_OK) {
    fail(db ? sqlite3_errmsg(db) : "Cannot open preference database");
    if (db) sqlite3_close(db);
    return NULL;
  }
  /* Same schema and journal mode as scripts/native/record-store.ts. */
  if (exec(db, "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS preferences (key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(key))") < 0) {
    sqlite3_close(db);
    return NULL;
  }
  return db;
}
int32_t ypref_close(void *handle) {
  sqlite3 *db = handle;
  int code = sqlite3_close(db);
  return code == SQLITE_OK ? 0 : fail(sqlite3_errmsg(db));
}
int32_t ypref_begin(void *handle, int32_t write) { return exec(handle, write ? "BEGIN IMMEDIATE" : "BEGIN"); }
int32_t ypref_commit(void *handle) { return exec(handle, "COMMIT"); }
int32_t ypref_rollback(void *handle) { return exec(handle, "ROLLBACK"); }
static sqlite3_stmt *prepare(sqlite3 *db, const char *sql) {
  sqlite3_stmt *statement = NULL;
  if (checked(db, sqlite3_prepare_v2(db, sql, -1, &statement, NULL)) < 0) return NULL;
  return statement;
}
static int bind_text(sqlite3_stmt *statement, int position, const uint8_t *text, size_t length) {
  /* SQLITE_TRANSIENT makes the statement independent of the borrowed span. */
  return checked(sqlite3_db_handle(statement), sqlite3_bind_text64(statement, position,
    (const char *)(length ? text : (const uint8_t *)""), length, SQLITE_TRANSIENT, SQLITE_UTF8));
}
static int finish(sqlite3_stmt *statement) {
  sqlite3 *db = sqlite3_db_handle(statement);
  int code = sqlite3_step(statement);
  int result = code == SQLITE_DONE ? 0 : fail(sqlite3_errmsg(db));
  sqlite3_finalize(statement);
  return result;
}
int32_t ypref_put(void *handle, const uint8_t *key, size_t key_size, const uint8_t *value, size_t value_size) {
  sqlite3_stmt *statement = prepare(handle, "INSERT INTO preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  if (!statement) return -1;
  if (bind_text(statement, 1, key, key_size) < 0 || bind_text(statement, 2, value, value_size) < 0) {
    sqlite3_finalize(statement); return -1;
  }
  return finish(statement);
}
int32_t ypref_delete(void *handle, const uint8_t *key, size_t key_size) {
  sqlite3_stmt *statement = prepare(handle, "DELETE FROM preferences WHERE key=?");
  if (!statement) return -1;
  if (bind_text(statement, 1, key, key_size) < 0) { sqlite3_finalize(statement); return -1; }
  return finish(statement);
}
int32_t ypref_clear(void *handle) { return exec(handle, "DELETE FROM preferences"); }
typedef void (*row_callback)(const uint8_t *, size_t, const uint8_t *, size_t, void *);
static int rows(sqlite3_stmt *statement, row_callback callback, void *context) {
  int code;
  while ((code = sqlite3_step(statement)) == SQLITE_ROW) {
    if (sqlite3_column_type(statement, 0) != SQLITE_TEXT || sqlite3_column_type(statement, 1) != SQLITE_TEXT) {
      sqlite3_finalize(statement);
      fail("Invalid preference value");
      return -2;
    }
    const uint8_t *key = sqlite3_column_text(statement, 0);
    size_t key_size = (size_t)sqlite3_column_bytes(statement, 0);
    const uint8_t *value = sqlite3_column_text(statement, 1);
    size_t value_size = (size_t)sqlite3_column_bytes(statement, 1);
    if (!key || !value) { sqlite3_finalize(statement); return fail("Out of memory"); }
    callback(key, key_size, value, value_size, context);
  }
  int result = code == SQLITE_DONE ? 0 : fail(sqlite3_errmsg(sqlite3_db_handle(statement)));
  sqlite3_finalize(statement);
  return result;
}
int32_t ypref_get(void *handle, const uint8_t *key, size_t key_size, row_callback callback, void *context) {
  sqlite3_stmt *statement = prepare(handle, "SELECT key,value FROM preferences WHERE key=?");
  if (!statement) return -1;
  if (bind_text(statement, 1, key, key_size) < 0) { sqlite3_finalize(statement); return -1; }
  return rows(statement, callback, context);
}
int32_t ypref_entries(void *handle, row_callback callback, void *context) {
  sqlite3_stmt *statement = prepare(handle, "SELECT key,value FROM preferences ORDER BY key");
  return statement ? rows(statement, callback, context) : -1;
}
