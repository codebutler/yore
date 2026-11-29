/** @import * as PlaywrightTypes from "playwright" */
import assert from "node:assert/strict";

/** @param {PlaywrightTypes.Page} page */
export async function runNativeCheckOverlapSuite(page) {
  await page.evaluate(async () => {
    const { mountNativeCheckOverlapContract } = await import("/scripts/e2e/fixtures/radio.mjs");
    window.__nativeCheckOverlap = mountNativeCheckOverlapContract();
  });
  const read = () => page.evaluate(() => window.__nativeCheckOverlap.read());
  const reset = () =>
    page.evaluate(() => {
      window.__nativeCheckOverlap.reset();
    });
  const checkbox = page.getByRole("checkbox", { name: "Overlap checkbox" });
  const radioB = page.getByRole("radio", { name: "Overlap radio B" });
  try {
    await reset();
    await checkbox.focus();
    await page.keyboard.down("Space");
    await page.evaluate(() => {
      window.__nativeCheckOverlap.clickCheckbox();
    });
    await page.keyboard.up("Space");
    const checkboxSpace = await read();
    assert.equal(checkboxSpace.checkbox, true, JSON.stringify(checkboxSpace));
    assert.equal(
      checkboxSpace.trace.filter((event) => event.type === "click").length,
      1,
      JSON.stringify(checkboxSpace),
    );

    await reset();
    await radioB.focus();
    await page.keyboard.down("Space");
    await page.evaluate(() => {
      window.__nativeCheckOverlap.clickRadioB();
    });
    await page.keyboard.up("Space");
    const radioSpace = await read();
    assert.deepEqual(
      { radioA: radioSpace.radioA, radioB: radioSpace.radioB },
      { radioA: false, radioB: true },
      JSON.stringify(radioSpace),
    );
    assert.equal(
      radioSpace.trace.filter((event) => event.type === "click").length,
      1,
      JSON.stringify(radioSpace),
    );

    await reset();
    const checkboxBounds = await checkbox.boundingBox();
    assert.ok(checkboxBounds);
    await page.mouse.move(
      checkboxBounds.x + checkboxBounds.width / 2,
      checkboxBounds.y + checkboxBounds.height / 2,
    );
    await page.mouse.down();
    await page.evaluate(() => {
      window.__nativeCheckOverlap.clickCheckbox();
    });
    await page.mouse.up();
    const checkboxPointer = await read();
    assert.equal(checkboxPointer.checkbox, false, JSON.stringify(checkboxPointer));
    assert.equal(
      checkboxPointer.trace.filter((event) => event.type === "click").length,
      2,
      JSON.stringify(checkboxPointer),
    );

    await reset();
    const radioBounds = await radioB.boundingBox();
    assert.ok(radioBounds);
    await page.mouse.move(
      radioBounds.x + radioBounds.width / 2,
      radioBounds.y + radioBounds.height / 2,
    );
    await page.mouse.down();
    await page.evaluate(() => {
      window.__nativeCheckOverlap.clickRadioB();
    });
    await page.mouse.up();
    const radioPointer = await read();
    assert.deepEqual(
      { radioA: radioPointer.radioA, radioB: radioPointer.radioB },
      { radioA: false, radioB: true },
      JSON.stringify(radioPointer),
    );
    assert.equal(
      radioPointer.trace.filter((event) => event.type === "click").length,
      2,
      JSON.stringify(radioPointer),
    );

    console.log(
      "CHECK_OVERLAP_TRACE",
      JSON.stringify({ checkboxSpace, radioSpace, checkboxPointer, radioPointer }),
    );
  } finally {
    await page.evaluate(() => {
      window.__nativeCheckOverlap.dispose();
      delete window.__nativeCheckOverlap;
    });
  }
}

/** @param {PlaywrightTypes.Page} page */
export async function runMigratedDomCheckSuite(page) {
  await page.evaluate(async () => {
    const { mountDomCheckTransactionFixture } = await import("/scripts/e2e/fixtures/radio.mjs");
    window.__domCheckTransaction = mountDomCheckTransactionFixture();
  });
  const read = () => page.evaluate(() => window.__domCheckTransaction.read());
  try {
    const defaultIsolation = await page.evaluate(
      () => window.__domCheckTransaction.defaultIsolation,
    );
    assert.deepEqual(defaultIsolation.states, [true, true]);
    assert.notEqual(defaultIsolation.names[0], defaultIsolation.names[1]);
    const initial = await read();
    assert.deepEqual(initial.semantic, { a: true, b: false, c: false, checkbox: false });
    assert.equal(initial.native.a.name, initial.native.b.name);
    assert.equal(initial.native.a.name, initial.native.c.name);
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(initial.native).map(([name, state]) => [name, state.checked]),
      ),
      initial.semantic,
    );

    const partialMount = await page.evaluate(() => window.__domCheckTransaction.failPartialMount());
    assert.match(partialMount.error, /injected DOM root append failure/);
    assert.equal(partialMount.after, partialMount.before);
    assert.deepEqual(partialMount.state.semantic, initial.semantic);
    assert.deepEqual(partialMount.state.native, initial.native);

    await page.evaluate(() => {
      window.__domCheckTransaction.clearTrace();
      window.__domCheckTransaction.cancelCheckboxWithAuthoredWrite();
      window.__domCheckTransaction.activateCheckbox();
    });
    await page.waitForTimeout(20);
    const canceledCheckbox = await read();
    assert.equal(canceledCheckbox.semantic.checkbox, true, JSON.stringify(canceledCheckbox));
    assert.deepEqual(
      canceledCheckbox.native.checkbox,
      { ...initial.native.checkbox, checked: true, ariaChecked: "true" },
      JSON.stringify(canceledCheckbox),
    );
    assert.deepEqual(canceledCheckbox.trace, [
      { stage: "press", name: "checkbox", checked: false },
    ]);

    await page.evaluate(() => {
      window.__domCheckTransaction.clearTrace();
      window.__domCheckTransaction.cancelRadioWithPeerWrite();
    });
    await page.locator("#transaction-radio-b").click();
    await page
      .waitForFunction(
        () => {
          const state = window.__domCheckTransaction.read();
          return !state.native.a.checked && !state.native.b.checked && state.native.c.checked;
        },
        null,
        { timeout: 1_000 },
      )
      .catch(() => {});
    const canceledRadio = await read();
    assert.deepEqual(
      { a: canceledRadio.semantic.a, b: canceledRadio.semantic.b, c: canceledRadio.semantic.c },
      { a: false, b: false, c: true },
      JSON.stringify(canceledRadio),
    );
    assert.equal(canceledRadio.native.a.checked, false, JSON.stringify(canceledRadio));
    assert.equal(canceledRadio.native.b.checked, false, JSON.stringify(canceledRadio));
    assert.equal(canceledRadio.native.c.checked, true, JSON.stringify(canceledRadio));
    assert.deepEqual(canceledRadio.trace, [{ stage: "press", name: "b", checked: false }]);

    const insertedFront = await page.evaluate(() =>
      window.__domCheckTransaction.insertCheckedAtFront(),
    );
    assert.equal(insertedFront.sameIncumbentNode, true, JSON.stringify(insertedFront));
    assert.deepEqual(insertedFront.semantic, { incoming: true, a: false, b: false, c: false });
    assert.equal(insertedFront.native.incoming.checked, true);
    assert.equal(insertedFront.native.a.checked, false);
    assert.equal(insertedFront.native.b.checked, false);
    assert.equal(insertedFront.native.c.checked, false);
    assert.equal(insertedFront.native.incoming.name, insertedFront.native.a.name);

    await page.evaluate(() => {
      window.__domCheckTransaction.clearTrace();
      window.__domCheckTransaction.emitUnpairedCheckboxChange(false);
    });
    const unpaired = await read();
    assert.equal(unpaired.semantic.checkbox, true, JSON.stringify(unpaired));
    assert.equal(unpaired.native.checkbox.checked, true, JSON.stringify(unpaired));
    assert.deepEqual(unpaired.trace, []);

    const overlapCheckbox = page.locator("#migrated-overlap-checkbox");
    const overlapRadioB = page.locator("#migrated-overlap-radio-b");
    await page.evaluate(() => {
      window.__domCheckTransaction.resetOverlap();
    });
    await overlapCheckbox.focus();
    await page.keyboard.down("Space");
    await page.evaluate(() => window.__domCheckTransaction.activateOverlapCheckbox());
    await page.keyboard.up("Space");
    assert.equal((await read()).overlap.checkbox, true);
    assert.equal(await overlapCheckbox.isChecked(), true);

    await page.evaluate(() => {
      window.__domCheckTransaction.resetOverlap();
    });
    const checkboxBounds = await overlapCheckbox.boundingBox();
    assert.ok(checkboxBounds);
    await page.mouse.move(
      checkboxBounds.x + checkboxBounds.width / 2,
      checkboxBounds.y + checkboxBounds.height / 2,
    );
    await page.mouse.down();
    await page.evaluate(() => window.__domCheckTransaction.activateOverlapCheckbox());
    await page.mouse.up();
    assert.equal((await read()).overlap.checkbox, false);
    assert.equal(await overlapCheckbox.isChecked(), false);

    await page.evaluate(() => {
      window.__domCheckTransaction.resetOverlap();
    });
    await overlapRadioB.focus();
    await page.keyboard.down("Space");
    await page.evaluate(() => window.__domCheckTransaction.activateOverlapRadioB());
    await page.keyboard.up("Space");
    assert.deepEqual((await read()).overlap, { checkbox: false, radioA: false, radioB: true });

    await page.evaluate(() => {
      window.__domCheckTransaction.resetOverlap();
    });
    const radioBounds = await overlapRadioB.boundingBox();
    assert.ok(radioBounds);
    await page.mouse.move(
      radioBounds.x + radioBounds.width / 2,
      radioBounds.y + radioBounds.height / 2,
    );
    await page.mouse.down();
    await page.evaluate(() => window.__domCheckTransaction.activateOverlapRadioB());
    await page.mouse.up();
    assert.deepEqual((await read()).overlap, { checkbox: false, radioA: false, radioB: true });

    for (const response of ["stop-propagation", "consume"]) {
      await page.evaluate((nextResponse) => {
        window.__domCheckTransaction.resetOverlap();
        window.__domCheckTransaction.setCheckboxChangeResponse(nextResponse);
      }, response);
      await overlapCheckbox.click();
      const responseState = await read();
      assert.equal(responseState.overlap.checkbox, true, JSON.stringify(responseState));
      assert.equal(responseState.nativeChangeBubbles, 0, JSON.stringify(responseState));
    }

    await page.evaluate(() => {
      window.__domCheckTransaction.mutateLifecycleOnNextPress();
    });
    await page.locator("#lifecycle-checkbox").click();
    await page.waitForTimeout(20);
    const staleLifecycle = await read();
    assert.deepEqual(staleLifecycle.lifecycle, { checked: false, presses: 1 });
    assert.equal(await page.locator("#lifecycle-checkbox").isChecked(), false);
    await page.locator("#lifecycle-checkbox").click();
    const freshLifecycle = await read();
    assert.deepEqual(freshLifecycle.lifecycle, { checked: true, presses: 2 });
    assert.equal(await page.locator("#lifecycle-checkbox").isChecked(), true);

    console.log(
      "MIGRATED_DOM_CHECK_TRACE",
      JSON.stringify({ initial, partialMount, canceledCheckbox, canceledRadio }),
    );
  } finally {
    await page.evaluate(() => {
      window.__domCheckTransaction.dispose();
      delete window.__domCheckTransaction;
    });
  }
}

/** @param {PlaywrightTypes.Page} page @param {string[]} pageErrors */
export async function runDomCheckFailureSuite(page, pageErrors) {
  await page.evaluate(async () => {
    const { mountDomCheckTransactionFixture } = await import("/scripts/e2e/fixtures/radio.mjs");
    window.__domCheckFailure = mountDomCheckTransactionFixture();
  });
  try {
    const before = await page.evaluate(() => window.__domCheckFailure.read());
    const errorStart = pageErrors.length;
    const throwingRecovery = await page.evaluate(() =>
      window.__domCheckFailure.throwThenActivateAgain(),
    );
    assert.deepEqual(throwingRecovery, {
      first: { semantic: false, native: false, presses: 1 },
      second: { semantic: true, native: true, presses: 2 },
    });
    const failed = await page.evaluate(() =>
      window.__domCheckFailure.failSecondProjectionDuringActivation(),
    );
    assert.equal(failed.injected, true, JSON.stringify(failed));
    assert.ok(failed.preparedCount >= 2, JSON.stringify(failed));
    assert.deepEqual(failed.state.semantic, before.semantic);
    assert.deepEqual(failed.state.native, before.native);
    assert.deepEqual(failed.failureState.semantic, [true, false]);
    assert.equal(failed.failureState.nativeChanges, 1, JSON.stringify(failed.failureState));
    assert.deepEqual(
      failed.failureState.native.map((state) => state.checked),
      [true, false],
    );
    const expectedErrors = pageErrors.splice(errorStart);
    assert.equal(expectedErrors.length, 2, JSON.stringify(expectedErrors));
    assert.ok(expectedErrors.some((error) => /injected check press failure/.test(error)));
    assert.ok(
      expectedErrors.some((error) => /injected second DOM check projection failure/.test(error)),
    );
  } finally {
    await page.evaluate(() => {
      window.__domCheckFailure.dispose();
      delete window.__domCheckFailure;
    });
  }
}

/** @param {PlaywrightTypes.Page} page */
export async function runShadowCheckScopeSuite(page) {
  await page.evaluate(async () => {
    const { mountShadowCheckScopeFixture } = await import("/scripts/e2e/fixtures/radio.mjs");
    window.__shadowCheckScope = mountShadowCheckScopeFixture();
  });
  const read = () => page.evaluate(() => window.__shadowCheckScope.read());
  try {
    const initial = await read();
    assert.equal(initial.rootsDifferent, true);
    assert.equal(initial.names[0], initial.names[1]);
    assert.deepEqual(initial.semantic, [true, false]);
    assert.deepEqual(initial.native, [true, false]);

    await page.evaluate(() => {
      window.__shadowCheckScope.resetArrow(false);
    });
    await page.keyboard.press("ArrowRight");
    const ordinaryArrow = await read();
    assert.equal(ordinaryArrow.active, "shadow-radio-b");
    assert.deepEqual(ordinaryArrow.semantic, [false, true]);
    assert.deepEqual(ordinaryArrow.native, [false, true]);
    assert.deepEqual(ordinaryArrow.arrowTrace, [
      { stage: "press", checked: false },
      { stage: "change", checked: true },
    ]);

    await page.evaluate(() => {
      window.__shadowCheckScope.resetArrow(true);
    });
    await page.keyboard.press("ArrowRight");
    const preventedArrow = await read();
    assert.equal(preventedArrow.active, "shadow-radio-b");
    assert.deepEqual(preventedArrow.semantic, [true, false]);
    assert.deepEqual(preventedArrow.native, [true, false]);
    assert.deepEqual(preventedArrow.arrowTrace, [{ stage: "press", checked: false }]);

    await page.evaluate(() => {
      window.__shadowCheckScope.selectB();
    });
    assert.deepEqual((await read()).semantic, [false, true]);
    assert.deepEqual((await read()).native, [false, true]);

    await page.evaluate(() => window.__shadowCheckScope.focusButtonA());
    assert.equal((await read()).active, "shadow-button-a");
    await page.keyboard.press("Tab");
    assert.equal((await read()).active, "shadow-button-b");
    await page.keyboard.press("Tab");
    assert.equal((await read()).active, "shadow-radio-b");
    await page.keyboard.press("Shift+Tab");
    assert.equal((await read()).active, "shadow-button-b");
    await page.keyboard.press("Shift+Tab");
    assert.equal((await read()).active, "shadow-button-a");
  } finally {
    await page.evaluate(() => {
      window.__shadowCheckScope.dispose();
      delete window.__shadowCheckScope;
    });
  }
}

/** @param {PlaywrightTypes.Page} page */
export async function runCheckboxFormSuite(page) {
  await page.evaluate(async () => {
    const { mountCheckboxFormContract } = await import("/scripts/e2e/fixtures/radio.mjs");
    window.__checkboxForm = mountCheckboxFormContract();
  });
  try {
    await page.evaluate(() => window.__checkboxForm.focus());
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.__checkboxForm.read()), {
      checked: false,
      submits: 1,
      presses: 0,
    });
  } finally {
    await page.evaluate(() => {
      window.__checkboxForm.dispose();
      delete window.__checkboxForm;
    });
  }
}
