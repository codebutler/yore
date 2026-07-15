/*
 * tama_wasm.c — pc's WebAssembly wrapper around TamaLIB
 * (https://github.com/jcrona/tamalib), the hardware-agnostic first-gen
 * Tamagotchi (E0C6S46) emulation library by Jean-Christophe Rona.
 *
 * Drives the Legacy app (js/apps/legacy/). Design notes:
 *  - The ROM is NOT compiled in. It is copyrighted and user-supplied; JS
 *    writes the raw ROM bytes into tama_rom_buffer() and calls tama_init().
 *  - No emscripten_run_script / JS callbacks. The HAL renders into static
 *    buffers (LCD row bitfields, icon states, sound state) that JS reads
 *    directly out of the wasm heap between tama_run() calls.
 *  - Pacing is cooperative: TamaLIB's sleep_until() just records the
 *    emulated deadline, and tama_run(max) steps the CPU only while that
 *    deadline lags the real clock — so the caller can pump at any cadence
 *    without blocking or drifting.
 *
 * Copyright (C) 2026 the pc project
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation; either version 2 of the License, or (at your
 * option) any later version. See LICENSE in this directory.
 */
#include <string.h>
#include <emscripten/emscripten.h>

#include "tamalib/tamalib.h"

#define TS_FREQ 1000000 /* timestamps in microseconds (see hal_types.h) */

/* ROM: the P1 dump (tama.b) is 12288 bytes = 6144 big-endian byte pairs,
 * each holding one 12-bit instruction word. The CPU's program counter is
 * 13 bits, so size the word buffer to 8192 to keep any fetch in bounds. */
#define ROM_BYTES_MAX 16384
#define ROM_WORDS 8192

static u8_t rom_bytes[ROM_BYTES_MAX];
static u12_t rom_words[ROM_WORDS];

/* Screen: 32x16 LCD as one u32 bitfield per row (bit 31-x set = pixel x on),
 * plus the 8 bezel icons. `frame` bumps on any change so JS knows to redraw. */
static u32_t lcd_rows[LCD_HEIGHT];
static u8_t icon_states[ICON_NUM];
static u32_t frame = 0;

/* Sound: latest buzzer frequency (dHz) and whether it is playing. */
static u32_t sound_dhz = 0;
static u8_t sound_on = 0;

/* Pacing: the deadline TamaLIB last asked to sleep until (emulated time in
 * µs, same wrapping clock as hal_get_timestamp). */
static timestamp_t deadline = 0;

/* If emulation falls further behind than this (tab suspended, window
 * hidden), resync instead of bursting through the backlog: u32 µs wraps at
 * ~71 min, so an unbounded catch-up cannot even measure large gaps. */
#define MAX_CATCHUP_US (5 * 60 * TS_FREQ)

static void *hal_malloc(u32_t size) { return NULL; }
static void hal_free(void *ptr) {}
static void hal_halt(void) {}
static bool_t hal_is_log_enabled(log_level_t level) { return 0; }
static void hal_log(log_level_t level, char *buff, ...) {}

static timestamp_t hal_get_timestamp(void)
{
	return (timestamp_t)(emscripten_get_now() * 1000.0);
}

static void hal_sleep_until(timestamp_t ts)
{
	deadline = ts; /* never block; tama_run() paces instead */
}

static void hal_update_screen(void)
{
	/* Rendering is pull-based (JS polls the buffers); nothing to do. */
}

static void hal_set_lcd_matrix(u8_t x, u8_t y, bool_t val)
{
	u32_t bit = 1u << (LCD_WIDTH - 1 - x);
	u32_t row = val ? (lcd_rows[y] | bit) : (lcd_rows[y] & ~bit);
	if (row != lcd_rows[y]) {
		lcd_rows[y] = row;
		frame++;
	}
}

static void hal_set_lcd_icon(u8_t icon, bool_t val)
{
	if (icon_states[icon] != val) {
		icon_states[icon] = val;
		frame++;
	}
}

static void hal_set_frequency(u32_t freq)
{
	sound_dhz = freq;
}

static void hal_play_frequency(bool_t en)
{
	sound_on = en ? 1 : 0;
}

static int hal_handler(void)
{
	return 0; /* buttons are pushed via tama_button() between runs */
}

static hal_t hal = {
	.malloc = &hal_malloc,
	.free = &hal_free,
	.halt = &hal_halt,
	.is_log_enabled = &hal_is_log_enabled,
	.log = &hal_log,
	.sleep_until = &hal_sleep_until,
	.get_timestamp = &hal_get_timestamp,
	.update_screen = &hal_update_screen,
	.set_lcd_matrix = &hal_set_lcd_matrix,
	.set_lcd_icon = &hal_set_lcd_icon,
	.set_frequency = &hal_set_frequency,
	.play_frequency = &hal_play_frequency,
	.handler = &hal_handler,
};

/* ── ROM & lifecycle ─────────────────────────────────────────────── */

EMSCRIPTEN_KEEPALIVE
u8_t *tama_rom_buffer(void)
{
	return rom_bytes;
}

EMSCRIPTEN_KEEPALIVE
u32_t tama_rom_buffer_size(void)
{
	return ROM_BYTES_MAX;
}

/* Initialize the emulator from `byte_len` ROM bytes previously written
 * into tama_rom_buffer(). Byte pairs are big-endian 12-bit words (the
 * layout of the standard tama.b dump). Returns 0 on success. */
EMSCRIPTEN_KEEPALIVE
int tama_init(u32_t byte_len)
{
	u32_t i, n;

	if (byte_len < 2 || byte_len > ROM_BYTES_MAX) {
		return 1;
	}

	memset(rom_words, 0, sizeof(rom_words));
	n = byte_len / 2;
	if (n > ROM_WORDS) {
		n = ROM_WORDS;
	}
	for (i = 0; i < n; i++) {
		rom_words[i] = (u12_t)(((rom_bytes[2 * i] << 8) | rom_bytes[2 * i + 1]) & 0xFFF);
	}

	memset(lcd_rows, 0, sizeof(lcd_rows));
	memset(icon_states, 0, sizeof(icon_states));
	frame++;
	sound_on = 0;

	tamalib_register_hal(&hal);
	if (tamalib_init(rom_words, NULL, TS_FREQ)) {
		return 2;
	}
	deadline = hal_get_timestamp();
	return 0;
}

/* ── Run loop ────────────────────────────────────────────────────── */

/* Step the CPU until emulated time catches up with the wall clock, or
 * `max_instructions` is hit (a per-call budget so a confused clock can
 * never wedge the worker). Returns the number of instructions run. */
EMSCRIPTEN_KEEPALIVE
u32_t tama_run(u32_t max_instructions)
{
	timestamp_t now = hal_get_timestamp();
	u32_t n = 0;

	if ((u32_t)(now - deadline) > MAX_CATCHUP_US && (int)(now - deadline) > 0) {
		/* Too far behind — skip ahead rather than replay the gap. */
		cpu_sync_ref_timestamp();
		deadline = now;
	}

	while (n < max_instructions && (int)(deadline - now) <= 0) {
		tamalib_step();
		n++;
	}
	return n;
}

EMSCRIPTEN_KEEPALIVE
void tama_button(u32_t btn, u32_t pressed)
{
	if (btn > BTN_RIGHT) {
		return;
	}
	tamalib_set_button((button_t)btn, pressed ? BTN_STATE_PRESSED : BTN_STATE_RELEASED);
}

/* ── Output buffers (JS reads these out of the heap) ─────────────── */

EMSCRIPTEN_KEEPALIVE
u32_t *tama_screen(void)
{
	return lcd_rows;
}

EMSCRIPTEN_KEEPALIVE
u8_t *tama_icons(void)
{
	return icon_states;
}

EMSCRIPTEN_KEEPALIVE
u32_t tama_frame(void)
{
	return frame;
}

/* Buzzer state: frequency in Hz (as float) while playing, -1 when silent. */
EMSCRIPTEN_KEEPALIVE
float tama_sound(void)
{
	return sound_on ? (float)sound_dhz / 10.0f : -1.0f;
}

/* ── Save / load ─────────────────────────────────────────────────── */

/* Flat little-endian u32 snapshot of TamaLIB's CPU state. Field order is
 * fixed; STATE_MAGIC/STATE_VERSION gate loads from older layouts. */
#define STATE_MAGIC 0x30414D54u /* "TMA0" */
#define STATE_VERSION 1
#define STATE_U32_COUNT (2 /* magic+version */ + 22 /* regs+timers */ + \
	4 * INT_SLOT_NUM + 1 /* halted */ + MEM_BUFFER_SIZE)

static u32_t state_buf[STATE_U32_COUNT];

EMSCRIPTEN_KEEPALIVE
u8_t *tama_state_buffer(void)
{
	return (u8_t *)state_buf;
}

EMSCRIPTEN_KEEPALIVE
u32_t tama_state_size(void)
{
	return sizeof(state_buf);
}

EMSCRIPTEN_KEEPALIVE
void tama_save(void)
{
	state_t *s = cpu_get_state();
	u32_t *p = state_buf;
	int i;

	*p++ = STATE_MAGIC;
	*p++ = STATE_VERSION;

	*p++ = *s->pc;
	*p++ = *s->x;
	*p++ = *s->y;
	*p++ = *s->a;
	*p++ = *s->b;
	*p++ = *s->np;
	*p++ = *s->sp;
	*p++ = *s->flags;

	*p++ = *s->tick_counter;
	*p++ = *s->clk_timer_2hz_timestamp;
	*p++ = *s->clk_timer_4hz_timestamp;
	*p++ = *s->clk_timer_8hz_timestamp;
	*p++ = *s->clk_timer_16hz_timestamp;
	*p++ = *s->clk_timer_32hz_timestamp;
	*p++ = *s->clk_timer_64hz_timestamp;
	*p++ = *s->clk_timer_128hz_timestamp;
	*p++ = *s->clk_timer_256hz_timestamp;
	*p++ = *s->prog_timer_timestamp;
	*p++ = *s->prog_timer_enabled;
	*p++ = *s->prog_timer_data;
	*p++ = *s->prog_timer_rld;

	*p++ = *s->call_depth;

	for (i = 0; i < INT_SLOT_NUM; i++) {
		*p++ = s->interrupts[i].factor_flag_reg;
		*p++ = s->interrupts[i].mask_reg;
		*p++ = s->interrupts[i].triggered;
		*p++ = s->interrupts[i].vector;
	}

	*p++ = *s->cpu_halted;

	for (i = 0; i < MEM_BUFFER_SIZE; i++) {
		*p++ = s->memory[i];
	}
}

/* Restore a snapshot previously written into tama_state_buffer().
 * Returns 0 on success, non-zero on a magic/version mismatch. */
EMSCRIPTEN_KEEPALIVE
int tama_load(void)
{
	state_t *s = cpu_get_state();
	u32_t *p = state_buf;
	int i;

	if (*p++ != STATE_MAGIC) {
		return 1;
	}
	if (*p++ != STATE_VERSION) {
		return 2;
	}

	*s->pc = (u13_t)*p++;
	*s->x = (u12_t)*p++;
	*s->y = (u12_t)*p++;
	*s->a = (u4_t)*p++;
	*s->b = (u4_t)*p++;
	*s->np = (u5_t)*p++;
	*s->sp = (u8_t)*p++;
	*s->flags = (u4_t)*p++;

	*s->tick_counter = *p++;
	*s->clk_timer_2hz_timestamp = *p++;
	*s->clk_timer_4hz_timestamp = *p++;
	*s->clk_timer_8hz_timestamp = *p++;
	*s->clk_timer_16hz_timestamp = *p++;
	*s->clk_timer_32hz_timestamp = *p++;
	*s->clk_timer_64hz_timestamp = *p++;
	*s->clk_timer_128hz_timestamp = *p++;
	*s->clk_timer_256hz_timestamp = *p++;
	*s->prog_timer_timestamp = *p++;
	*s->prog_timer_enabled = (bool_t)*p++;
	*s->prog_timer_data = (u8_t)*p++;
	*s->prog_timer_rld = (u8_t)*p++;

	*s->call_depth = *p++;

	for (i = 0; i < INT_SLOT_NUM; i++) {
		s->interrupts[i].factor_flag_reg = (u4_t)*p++;
		s->interrupts[i].mask_reg = (u4_t)*p++;
		s->interrupts[i].triggered = (bool_t)*p++;
		s->interrupts[i].vector = (u8_t)*p++;
	}

	*s->cpu_halted = (bool_t)*p++;

	for (i = 0; i < MEM_BUFFER_SIZE; i++) {
		s->memory[i] = (MEM_BUFFER_TYPE)*p++;
	}

	tamalib_refresh_hw();
	cpu_sync_ref_timestamp();
	deadline = hal_get_timestamp();
	return 0;
}
