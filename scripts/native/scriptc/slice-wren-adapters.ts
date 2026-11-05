import type { ServiceBinding } from "../../../sdk/wren/bindings/define.ts";
import { bindings as m_gui_bars } from "../../../sdk/wren/generated/gui/bars/host.ts";
import { bindings as m_gui_commands } from "../../../sdk/wren/generated/gui/commands/host.ts";
import { bindings as m_gui_content } from "../../../sdk/wren/generated/gui/content/host.ts";
import { bindings as m_gui_document } from "../../../sdk/wren/generated/gui/document/host.ts";
import { bindings as m_gui_engines } from "../../../sdk/wren/generated/gui/engines/host.ts";
import { bindings as m_gui_floating } from "../../../sdk/wren/generated/gui/floating/host.ts";
import { bindings as m_gui_form } from "../../../sdk/wren/generated/gui/form/host.ts";
import { bindings as m_gui_lists } from "../../../sdk/wren/generated/gui/lists/host.ts";
import { bindings as m_gui_mesh } from "../../../sdk/wren/generated/gui/mesh/host.ts";
import { bindings as m_gui_palette } from "../../../sdk/wren/generated/gui/palette/host.ts";
import { bindings as m_gui_pictures } from "../../../sdk/wren/generated/gui/pictures/host.ts";
import { bindings as m_gui_printer } from "../../../sdk/wren/generated/gui/printer/host.ts";
import { bindings as m_gui_sheet } from "../../../sdk/wren/generated/gui/sheet/host.ts";
import { bindings as m_gui_status } from "../../../sdk/wren/generated/gui/status/host.ts";
import { bindings as m_gui_styled_document } from "../../../sdk/wren/generated/gui/styled-document/host.ts";
import { bindings as m_gui_styled_text } from "../../../sdk/wren/generated/gui/styled-text/host.ts";
import { bindings as m_gui_toolbar_item } from "../../../sdk/wren/generated/gui/toolbar-item/host.ts";
import { bindings as m_gui_toolkit } from "../../../sdk/wren/generated/gui/toolkit/host.ts";
import { bindings as m_gui_tools } from "../../../sdk/wren/generated/gui/tools/host.ts";
import { bindings as m_gui_undo_history } from "../../../sdk/wren/generated/gui/undo-history/host.ts";
import { bindings as m_gui_values } from "../../../sdk/wren/generated/gui/values/host.ts";
import { bindings as m_gui_vector } from "../../../sdk/wren/generated/gui/vector/host.ts";
import { bindings as m_gui_widget_kernel } from "../../../sdk/wren/generated/gui/widget-kernel/host.ts";
import { bindings as m_std_time } from "../../../sdk/wren/generated/std/time/host.ts";
import { bindings as m_std_timers } from "../../../sdk/wren/generated/std/timers/host.ts";
import { bindings as m_system_program } from "../../../sdk/wren/generated/system/program/host.ts";

/** Actual toolkit, clock and Program adapters offered by the slice. */
export const bindings: readonly ServiceBinding[] = [
  ...m_gui_bars,
  ...m_gui_commands,
  ...m_gui_content,
  ...m_gui_document,
  ...m_gui_engines,
  ...m_gui_floating,
  ...m_gui_form,
  ...m_gui_lists,
  ...m_gui_mesh,
  ...m_gui_palette,
  ...m_gui_pictures,
  ...m_gui_printer,
  ...m_gui_sheet,
  ...m_gui_status,
  ...m_gui_styled_document,
  ...m_gui_styled_text,
  ...m_gui_toolbar_item,
  ...m_gui_toolkit,
  ...m_gui_tools,
  ...m_gui_undo_history,
  ...m_gui_values,
  ...m_gui_vector,
  ...m_gui_widget_kernel,
  ...m_std_time,
  ...m_std_timers,
  ...m_system_program,
];
