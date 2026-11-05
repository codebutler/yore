(async () => {
  const { parseProject } = await import('/sdk/wren/runtime/project-model.ts');
  const { surfaceImageParts } = await import('/sdk/wren/runtime/print-view.ts');
  const { BUILTIN_CONTROLS } = await import('/sdk/wren/runtime/controls/registry.ts');
  const { paintControlPreview } = await import('/sdk/wren/runtime/control-preview.ts');
  const { Window, Box, Text } = await import('/sdk/gui/toolkit.ts');
  const { desktopEnvironment } = await import('/sdk/system/environment/internal/ui-environment.ts');
  const project = parseProject(await (await fetch('/apps/clock/clock.wap')).text());
  const unit = project.userControls[0];
  const errors = [];
  const row = new Box().flexRow().gap(20).padding(16);
  const previews = [];
  for (const label of ['Original · 10:08:30', 'Property update · 04:08:30', 'Error overlay']) {
    const parts = surfaceImageParts(BUILTIN_CONTROLS, unit.doc);
    row.child(new Box().flow("column").gap(8).child(new Text(label)).child(parts.box));
    const changed = label === 'Error overlay' ? { ...unit, doc: { ...unit.doc, code: unit.doc.code.replace('AnalogClock.paintFace(p, data["hour"], data["minute"], data["second"])', 'Fiber.abort("R19 preview error")') }} : unit;
    const handle = paintControlPreview(project, changed, {}, parts.instances, parts.box, e => errors.push(e));
    previews.push(handle);
  }
  const win = new Window().title('R19 · production worker previews').setBodySize(620, 250).child(row);
  await win.show(null, undefined, undefined, undefined, desktopEnvironment());
  window.r19Probe = { previews, errors, win };
  return { label:'Clock source, real preview API, actual worker drawing', previews:previews.length };
})()
