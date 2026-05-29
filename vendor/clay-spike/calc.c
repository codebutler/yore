// Clay spike — minimal "static calc layout" to evaluate Clay as a layout
// engine for pc-ui. Hardcoded UI (no input, no state); we're measuring
// authoring DX + output bundle size + render-command shape.

#define CLAY_IMPLEMENTATION
#include "clay.h"

static const Clay_Color COLOR_WINDOW_BG = (Clay_Color) {242, 246, 250, 255};
static const Clay_Color COLOR_BUTTON_BG = (Clay_Color) {228, 236, 245, 255};
static const Clay_Color COLOR_ACCENT_04 = (Clay_Color) { 40,  70, 140,  10};
static const Clay_Color COLOR_ACCENT_07 = (Clay_Color) { 40,  70, 140,  18};
static const Clay_Color COLOR_ACCENT_18 = (Clay_Color) { 40,  70, 140,  46};
static const Clay_Color COLOR_ACCENT_30 = (Clay_Color) { 40,  70, 140,  76};
static const Clay_Color COLOR_ACCENT_40 = (Clay_Color) { 40,  70, 140, 102};

static const uint16_t FONT_VT323    = 0;
static const uint16_t FONT_BITCOUNT = 1;

static void button_cell(Clay_String label, Clay_Color bg) {
    CLAY(CLAY_ID(""), {
        .layout = {
            .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) },
            .childAlignment = { CLAY_ALIGN_X_CENTER, CLAY_ALIGN_Y_CENTER }
        },
        .backgroundColor = bg,
        .border = { .color = COLOR_ACCENT_40, .width = CLAY_BORDER_OUTSIDE(1) }
    }) {
        CLAY_TEXT(label, CLAY_TEXT_CONFIG({ .fontId = FONT_VT323, .fontSize = 18, .textColor = {40, 60, 120, 229} }));
    }
}

static void calc_row4(const char* a, const char* b, const char* c, const char* d, Clay_Color d_bg) {
    CLAY(CLAY_ID(""), {
        .layout = {
            .layoutDirection = CLAY_LEFT_TO_RIGHT,
            .childGap = 4,
            .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) }
        }
    }) {
        Clay_String sa = { .length = 1, .chars = a };
        Clay_String sb = { .length = (uint32_t)(b[1] ? 2 : 1), .chars = b };
        Clay_String sc = { .length = 1, .chars = c };
        Clay_String sd = { .length = (uint32_t)(d[1] ? (d[2] ? 3 : 2) : 1), .chars = d };
        button_cell(sa, COLOR_BUTTON_BG);
        button_cell(sb, COLOR_BUTTON_BG);
        button_cell(sc, COLOR_BUTTON_BG);
        button_cell(sd, d_bg);
    }
}

__attribute__((import_module("js"), import_name("measureText")))
Clay_Dimensions js_measureText(Clay_StringSlice text, Clay_TextElementConfig *config, void *userData);

__attribute__((export_name("RenderCalc")))
Clay_RenderCommandArray RenderCalc(float width, float height) {
    Clay_SetLayoutDimensions((Clay_Dimensions){ width, height });
    Clay_BeginLayout();

    CLAY(CLAY_ID("Root"), {
        .layout = {
            .layoutDirection = CLAY_TOP_TO_BOTTOM,
            .padding = { 10, 10, 10, 10 },
            .childGap = 8,
            .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) }
        },
        .backgroundColor = COLOR_WINDOW_BG
    }) {
        // Display label
        CLAY(CLAY_ID("Display"), {
            .layout = {
                .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_FIXED(45) },
                .padding = { 10, 10, 8, 8 },
                .childAlignment = { CLAY_ALIGN_X_RIGHT, CLAY_ALIGN_Y_CENTER }
            },
            .backgroundColor = COLOR_ACCENT_04,
            .border = { .color = COLOR_ACCENT_30, .width = CLAY_BORDER_OUTSIDE(1) }
        }) {
            Clay_String s = { .length = 1, .chars = "0" };
            CLAY_TEXT(s, CLAY_TEXT_CONFIG({ .fontId = FONT_BITCOUNT, .fontSize = 26, .textColor = {40, 60, 120, 229} }));
        }

        // Grid: 5 rows of 4 buttons; vstack of hstacks.
        CLAY(CLAY_ID("Grid"), {
            .layout = {
                .layoutDirection = CLAY_TOP_TO_BOTTOM,
                .childGap = 4,
                .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) }
            }
        }) {
            calc_row4("C", "\xC2\xB1", "%", "\xC3\xB7", COLOR_ACCENT_07);
            calc_row4("7", "8", "9", "\xC3\x97", COLOR_ACCENT_07);
            calc_row4("4", "5", "6", "\xE2\x88\x92", COLOR_ACCENT_07);
            calc_row4("1", "2", "3", "+", COLOR_ACCENT_07);

            // Bottom row: 0 (span 2 via flex weight) + . + =
            CLAY(CLAY_ID("BottomRow"), {
                .layout = {
                    .layoutDirection = CLAY_LEFT_TO_RIGHT,
                    .childGap = 4,
                    .sizing = { CLAY_SIZING_GROW(0), CLAY_SIZING_GROW(0) }
                }
            }) {
                // 0 button — weighted 2x via two siblings? Clay's GROW uses ratios.
                // We give the "0" a wider min-size as a crude span emulation.
                CLAY(CLAY_ID("Zero"), {
                    .layout = {
                        .sizing = { CLAY_SIZING_GROW(.min = 0), CLAY_SIZING_GROW(0) },
                        .childAlignment = { CLAY_ALIGN_X_CENTER, CLAY_ALIGN_Y_CENTER }
                    },
                    .backgroundColor = COLOR_BUTTON_BG,
                    .border = { .color = COLOR_ACCENT_40, .width = CLAY_BORDER_OUTSIDE(1) }
                }) {
                    Clay_String s = { .length = 1, .chars = "0" };
                    CLAY_TEXT(s, CLAY_TEXT_CONFIG({ .fontId = FONT_VT323, .fontSize = 18, .textColor = {40, 60, 120, 229} }));
                }
                Clay_String sd = { .length = 1, .chars = "." };
                button_cell(sd, COLOR_BUTTON_BG);
                Clay_String se = { .length = 1, .chars = "=" };
                button_cell(se, COLOR_ACCENT_18);
            }
        }
    }

    return Clay_EndLayout(0.0f);
}

__attribute__((export_name("Init")))
void Init(float width, float height) {
    static uint8_t memBuffer[1024 * 1024];  // 1 MB arena
    uint32_t totalMemorySize = Clay_MinMemorySize();
    Clay_Arena clayMemory = Clay_CreateArenaWithCapacityAndMemory(totalMemorySize, memBuffer);
    Clay_Initialize(clayMemory, (Clay_Dimensions){ width, height }, (Clay_ErrorHandler){ 0 });
    Clay_SetMeasureTextFunction(js_measureText, 0);
}
