/* Static SQLite primitives for the existing userFS storage policy. A connection
 * and its statements belong to the opening script thread. All incoming spans
 * are borrowed for the call; SQLite copies bound text/blob data. */
#include <sqlite3.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <limits.h>

static _Thread_local char error_message[1024];
static _Thread_local int error_code;

static int fail(int code, const char *message) {
  error_code = code & 0xff;
  snprintf(error_message, sizeof(error_message), "%s", message);
  return -1;
}
static int checked(sqlite3 *db, int code) {
  return code == SQLITE_OK ? 0 : fail(code, sqlite3_errmsg(db));
}
static char *cstring(const uint8_t *bytes, size_t length) {
  if (!length || length > INT_MAX || memchr(bytes, 0, length)) {
    fail(SQLITE_MISUSE, "SQLite requires nonempty text without embedded NUL");
    return NULL;
  }
  char *copy = malloc(length + 1);
  if (!copy) { fail(SQLITE_NOMEM, "Out of memory"); return NULL; }
  memcpy(copy, bytes, length);
  copy[length] = 0;
  return copy;
}
int32_t yfsq_error_code(void) { return error_code; }
uint32_t yfsq_error_length(void) { return (uint32_t)strlen(error_message); }
void yfsq_error_copy(uint8_t *out, size_t size) {
  size_t length = strlen(error_message);
  if (size >= length && length) memcpy(out, error_message, length);
}
void *yfsq_open(const uint8_t *path, size_t size, int32_t create) {
  char *name = cstring(path, size);
  if (!name) return NULL;
  sqlite3 *db = NULL;
  int flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOMUTEX;
  if (create) flags |= SQLITE_OPEN_CREATE;
  int code = sqlite3_open_v2(name, &db, flags, NULL);
  free(name);
  if (code != SQLITE_OK) {
    fail(code, db ? sqlite3_errmsg(db) : "Cannot open SQLite database");
    if (db) sqlite3_close(db);
    return NULL;
  }
  return db;
}
int32_t yfsq_close(void *handle) {
  sqlite3 *db = handle;
  return checked(db, sqlite3_close(db));
}
int32_t yfsq_exec(void *handle, const uint8_t *sql, size_t size) {
  char *text = cstring(sql, size);
  if (!text) return -1;
  int result = checked(handle, sqlite3_exec(handle, text, NULL, NULL, NULL));
  free(text);
  return result;
}
void *yfsq_prepare(void *handle, const uint8_t *sql, size_t size) {
  char *text = cstring(sql, size);
  if (!text) return NULL;
  sqlite3_stmt *statement = NULL;
  const char *tail = NULL;
  int code = sqlite3_prepare_v2(handle, text, -1, &statement, &tail);
  if (code != SQLITE_OK) {
    checked(handle, code);
  } else if (!statement) {
    fail(SQLITE_MISUSE, "SQLite query contains no statement");
  } else {
    // Whitespace/comments may follow the single statement. Never silently
    // discard a second statement in the query interface.
    sqlite3_stmt *extra = NULL;
    code = sqlite3_prepare_v2(handle, tail, -1, &extra, NULL);
    if (code == SQLITE_OK && !extra) { free(text); return statement; }
    if (extra) sqlite3_finalize(extra);
    if (code != SQLITE_OK) checked(handle, code);
    else fail(SQLITE_MISUSE, "SQLite query contains multiple statements");
  }
  if (statement) sqlite3_finalize(statement);
  free(text);
  return NULL;
}
void yfsq_finalize(void *handle) { sqlite3_finalize(handle); }
int32_t yfsq_bind_count(void *handle) { return sqlite3_bind_parameter_count(handle); }
int32_t yfsq_bind_null(void *handle, int32_t index) {
  return checked(sqlite3_db_handle(handle), sqlite3_bind_null(handle, index));
}
int32_t yfsq_bind_integer(void *handle, int32_t index, int64_t value) {
  return checked(sqlite3_db_handle(handle), sqlite3_bind_int64(handle, index, value));
}
int32_t yfsq_bind_number(void *handle, int32_t index, double value) {
  return checked(sqlite3_db_handle(handle), sqlite3_bind_double(handle, index, value));
}
int32_t yfsq_bind_text(void *handle, int32_t index, const uint8_t *text, size_t size) {
  return checked(sqlite3_db_handle(handle), sqlite3_bind_text64(handle, index,
    (const char *)(size ? text : (const uint8_t *)""), size, SQLITE_TRANSIENT, SQLITE_UTF8));
}
int32_t yfsq_bind_blob(void *handle, int32_t index, const uint8_t *bytes, size_t size) {
  return checked(sqlite3_db_handle(handle), sqlite3_bind_blob64(handle, index,
    size ? bytes : (const uint8_t *)"", size, SQLITE_TRANSIENT));
}
int32_t yfsq_step(void *handle) {
  int code = sqlite3_step(handle);
  if (code == SQLITE_ROW) return 1;
  if (code == SQLITE_DONE) return 0;
  return fail(code, sqlite3_errmsg(sqlite3_db_handle(handle)));
}
int32_t yfsq_column_count(void *handle) { return sqlite3_column_count(handle); }
uint32_t yfsq_column_name_length(void *handle, int32_t index) {
  const char *name = sqlite3_column_name(handle, index);
  return name ? (uint32_t)strlen(name) : 0;
}
int32_t yfsq_column_name_copy(void *handle, int32_t index, uint8_t *out, size_t size) {
  const char *name = sqlite3_column_name(handle, index);
  if (!name) return fail(SQLITE_NOMEM, "Missing SQLite column name");
  size_t length = strlen(name);
  if (size < length) return fail(SQLITE_MISUSE, "SQLite column name buffer is too small");
  if (length) memcpy(out, name, length);
  return 0;
}
int32_t yfsq_column_type(void *handle, int32_t index) { return sqlite3_column_type(handle, index); }
int64_t yfsq_column_integer(void *handle, int32_t index) { return sqlite3_column_int64(handle, index); }
double yfsq_column_number(void *handle, int32_t index) { return sqlite3_column_double(handle, index); }
int32_t yfsq_column_size(void *handle, int32_t index) { return sqlite3_column_bytes(handle, index); }
int32_t yfsq_column_copy(void *handle, int32_t index, uint8_t *out, size_t size) {
  int type = sqlite3_column_type(handle, index);
  if (type != SQLITE_TEXT && type != SQLITE_BLOB) return fail(SQLITE_MISUSE, "SQLite column is not bytes");
  const void *bytes = type == SQLITE_TEXT ? (const void *)sqlite3_column_text(handle, index)
                                        : sqlite3_column_blob(handle, index);
  size_t length = (size_t)sqlite3_column_bytes(handle, index);
  if (!bytes && (type == SQLITE_TEXT || length || sqlite3_errcode(sqlite3_db_handle(handle)) == SQLITE_NOMEM))
    return fail(SQLITE_NOMEM, "Cannot read SQLite column");
  if (size < length) return fail(SQLITE_MISUSE, "SQLite column buffer is too small");
  if (length) memcpy(out, bytes, length);
  return 0;
}
int64_t yfsq_changes(void *handle) { return sqlite3_changes64(handle); }
int64_t yfsq_last_insert_rowid(void *handle) { return sqlite3_last_insert_rowid(handle); }
