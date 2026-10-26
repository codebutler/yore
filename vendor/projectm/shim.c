/*
 * A small C surface over libprojectM's C API, so the JavaScript side calls a
 * handful of plain functions on one instance instead of passing handles,
 * string arrays and callbacks across the wasm boundary.
 *
 * Every function must be called with the instance's WebGL2 context current:
 * the embedder creates the context itself and binds it with
 * `Module.GL.registerContext(gl, { majorVersion: 2 })` +
 * `Module.GL.makeContextCurrent(handle)` before `pm_create`. The module never
 * creates a canvas or a context of its own.
 *
 * The embedder drives every preset change: `pm_create` turns projectM's own
 * switching off (a preset duration of years, hard cuts disabled).
 *
 * This file is pc source (not upstream projectM): edit it, then re-run
 * vendor/projectm/build.sh.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include <emscripten/emscripten.h>

#include <projectM-4/projectM.h>

static projectm_handle pm = NULL;
static bool load_failed = false;

static void on_switch_failed(const char* preset_filename, const char* message, void* user_data)
{
    (void)preset_filename;
    (void)message;
    (void)user_data;
    load_failed = true;
}

/* projectM asks for a new preset when its duration runs out or a hard cut
 * fires. Both are turned off, and the embedder decides anyway: ignore it. */
static void on_switch_requested(bool is_hard_cut, void* user_data)
{
    (void)is_hard_cut;
    (void)user_data;
}

/* 0 = ok, nonzero = failure (projectM could not initialize, e.g. its idle
 * preset's shaders did not compile in this context). */
EMSCRIPTEN_KEEPALIVE int pm_create(int width, int height)
{
    if (pm != NULL)
    {
        projectm_destroy(pm);
        pm = NULL;
    }
    pm = projectm_create();
    if (pm == NULL)
    {
        return 1;
    }
    projectm_set_preset_switch_failed_event_callback(pm, on_switch_failed, NULL);
    projectm_set_preset_switch_requested_event_callback(pm, on_switch_requested, NULL);
    projectm_set_preset_duration(pm, 1.0e9);
    projectm_set_hard_cut_enabled(pm, false);
    projectm_set_window_size(pm, (size_t)(width > 0 ? width : 1), (size_t)(height > 0 ? height : 1));
    return 0;
}

EMSCRIPTEN_KEEPALIVE void pm_destroy(void)
{
    if (pm != NULL)
    {
        projectm_destroy(pm);
        pm = NULL;
    }
}

EMSCRIPTEN_KEEPALIVE void pm_resize(int width, int height)
{
    if (pm == NULL)
    {
        return;
    }
    projectm_set_window_size(pm, (size_t)(width > 0 ? width : 1), (size_t)(height > 0 ? height : 1));
}

/* Loads a preset from its .milk text (NUL-terminated UTF-8). smooth != 0
 * blends from the current preset over the soft-cut duration; 0 cuts at once.
 * Returns 0 when projectM took it, nonzero when it rejected it (the text did
 * not parse, or an expression in it failed): the failure callback fires
 * synchronously inside projectm_load_preset_data, and the previous preset
 * keeps running. A shader that fails to compile is NOT a rejection: projectM
 * draws that preset with its default shader instead, and this returns 0. */
EMSCRIPTEN_KEEPALIVE int pm_load_preset(const char* utf8, int smooth)
{
    if (pm == NULL || utf8 == NULL)
    {
        return 1;
    }
    load_failed = false;
    projectm_load_preset_data(pm, utf8, smooth != 0);
    return load_failed ? 1 : 0;
}

/* count = the number of mono 8-bit samples (128 = silence). */
EMSCRIPTEN_KEEPALIVE void pm_pcm_u8_mono(const uint8_t* samples, int count)
{
    if (pm == NULL || samples == NULL || count <= 0)
    {
        return;
    }
    projectm_pcm_add_uint8(pm, samples, (unsigned int)count, PROJECTM_MONO);
}

EMSCRIPTEN_KEEPALIVE void pm_render(void)
{
    if (pm == NULL)
    {
        return;
    }
    projectm_opengl_render_frame(pm);
}

EMSCRIPTEN_KEEPALIVE void pm_set_soft_cut(double seconds)
{
    if (pm == NULL)
    {
        return;
    }
    projectm_set_soft_cut_duration(pm, seconds);
}

/* One texture search path in the module's FS (e.g. "/textures"). Reloads
 * every texture, so call it once after writing the files, not per frame. */
EMSCRIPTEN_KEEPALIVE void pm_set_texture_path(const char* path)
{
    if (pm == NULL || path == NULL)
    {
        return;
    }
    const char* paths[1] = {path};
    projectm_set_texture_search_paths(pm, paths, 1);
}
