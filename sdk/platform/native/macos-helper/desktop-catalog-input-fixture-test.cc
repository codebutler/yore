#include "desktop-catalog-input-fixture.h"

#include <cstdio>
#include <cstdlib>
#include <string>

namespace fixture = yore::native::phase2::helper::acceptance;

namespace {

size_t assertions = 0;

[[noreturn]] void Fail(const char *expression, int line) {
  std::fprintf(stderr, "desktop catalog input fixture assertion failed at line %d: %s\n",
               line, expression);
  std::exit(1);
}

#define EXPECT(value)                                                          \
  do {                                                                         \
    assertions++;                                                              \
    if (!(value))                                                              \
      Fail(#value, __LINE__);                                                   \
  } while (false)

void Confirm(fixture::DesktopCatalogInputFixture *subject,
             const fixture::CatalogInputAction &action) {
  std::string error;
  EXPECT(subject->Confirm(action, &error));
  EXPECT(error.empty());
}

void TestOrderedRecoveryAndResize() {
  fixture::DesktopCatalogInputFixture subject;
  fixture::CatalogInputFacts facts;
  EXPECT(!subject.Peek(facts));
  facts.initialGenerationPresented = true;
  facts.hostInputLive = true;
  EXPECT(!facts.hostFocused); // Stage 1 owns synthetic focus acquisition.
  const auto first = subject.Peek(facts);
  EXPECT(first && first->kind == fixture::CatalogInputActionKind::InjectStage);
  EXPECT(first->stage == fixture::CatalogInputStage::ClickThenFocusLoss);
  EXPECT(subject.Peek(facts) == first); // Peek does not consume queue ownership.
  Confirm(&subject, *first);
  EXPECT(!subject.Peek(facts));
  std::string error;
  EXPECT(subject.ObserveStageComplete(first->stage, 2, &error));
  EXPECT(!subject.Peek(facts));
  facts.hostFocused = true; // Stage 1 ends with synthetic focus recovery.
  facts.firstClickCheckpointCaptured = true;
  const auto second = subject.Peek(facts);
  EXPECT(second && second->stage ==
                       fixture::CatalogInputStage::RecoveredClickWheelAndHold);
  Confirm(&subject, *second);
  EXPECT(subject.ObserveStageComplete(second->stage, 3, &error));
  EXPECT(!subject.Peek(facts));
  facts.recoveredClickCheckpointCaptured = true;
  const auto resize = subject.Peek(facts);
  EXPECT(resize && resize->kind == fixture::CatalogInputActionKind::RequestResize);
  Confirm(&subject, *resize);
  EXPECT(!subject.Peek(facts));
  facts.hostInputLive = false;
  facts.resizeGeometryObserved = true;
  const auto release = subject.Peek(facts);
  EXPECT(release && release->stage ==
                        fixture::CatalogInputStage::ReleaseAfterGeometryLoss);
  Confirm(&subject, *release);
  EXPECT(subject.ObserveStageComplete(release->stage, 4, &error));
  EXPECT(!subject.Peek(facts));
  facts.replacementGenerationPresented = true;
  facts.hostInputLive = true;
  facts.hostFocused = false;
  EXPECT(!subject.Peek(facts));
  facts.hostFocused = true;
  const auto finalClick = subject.Peek(facts);
  EXPECT(finalClick && finalClick->stage ==
                           fixture::CatalogInputStage::FreshClickAfterGeometryRecovery);
  Confirm(&subject, *finalClick);
  EXPECT(subject.ObserveStageComplete(finalClick->stage, 4, &error));
  EXPECT(!subject.Peek(facts));
  facts.freshClickCheckpointCaptured = true;
  const auto complete = subject.Peek(facts);
  EXPECT(complete && complete->kind == fixture::CatalogInputActionKind::Complete);
  Confirm(&subject, *complete);
  EXPECT(subject.complete());
  EXPECT(subject.completedStages() == 4);
  EXPECT(!subject.Peek(facts));
}

void TestStaleConfirmationsDoNotAdvance() {
  fixture::DesktopCatalogInputFixture subject;
  std::string error;
  const fixture::CatalogInputAction wrong{
      fixture::CatalogInputActionKind::InjectStage,
      fixture::CatalogInputStage::RecoveredClickWheelAndHold};
  EXPECT(!subject.Confirm(wrong, &error));
  EXPECT(!error.empty());
  error.clear();
  EXPECT(!subject.ObserveStageComplete(
      fixture::CatalogInputStage::ClickThenFocusLoss, 1, &error));
  EXPECT(!error.empty());
  EXPECT(!subject.complete());
  EXPECT(subject.completedStages() == 0);
}

} // namespace

int main() {
  TestOrderedRecoveryAndResize();
  TestStaleConfirmationsDoNotAdvance();
  std::printf("{\"classification\":\"desktop-catalog-input-fixture-pass\","
              "\"assertions\":%zu}\n",
              assertions);
  return 0;
}
