#include "desktop-catalog-checkpoint.h"

#include "phase2-presentation.h"
#include "transport-core.h"

#include <array>
#include <cstdio>
#include <cstdlib>
#include <span>

namespace fixture = yore::native::phase2::helper::acceptance;
namespace wire = yore::native::transport;

namespace {

size_t assertions = 0;

[[noreturn]] void Fail(const char *expression, int line) {
  std::fprintf(stderr,
               "desktop catalog checkpoint assertion failed at line %d: %s\n",
               line, expression);
  std::exit(1);
}

#define EXPECT(value)                                                          \
  do {                                                                         \
    assertions++;                                                              \
    if (!(value))                                                              \
      Fail(#value, __LINE__);                                                   \
  } while (false)

using Error = fixture::CatalogFixtureCheckpointError;
using Stage = fixture::CatalogFixtureCheckpointStage;
using Semantic = fixture::CatalogFixtureSemanticState;

fixture::CatalogFixtureCheckpoint Checkpoint(
    Stage stage, fixture::CatalogFixtureFrameIdentity frame) {
  Semantic semantic = Semantic::FirstSevenSecondZero;
  if (stage == Stage::RecoveredClick)
    semantic = Semantic::FirstSevenSecondEight;
  else if (stage == Stage::FreshClickAfterRecovery)
    semantic = Semantic::FirstSevenSecondEightyNine;
  return {stage, semantic, frame};
}

void TestCodecAndModeAdmission() {
  const auto value = Checkpoint(Stage::RecoveredClick, {7, 11, 19});
  std::array<uint8_t, fixture::kCatalogFixtureCheckpointBytes> bytes{};
  EXPECT(fixture::kCatalogFixtureCheckpointMessageKind == 0x10c);
  EXPECT(fixture::kCatalogFixtureCheckpointDescriptorCount == 0);
  EXPECT(wire::Phase1Policy().FindRule(
             fixture::kCatalogFixtureCheckpointMessageKind) == nullptr);
  EXPECT(wire::Phase2Slice1Policy().FindRule(
             fixture::kCatalogFixtureCheckpointMessageKind) == nullptr);
  EXPECT(wire::Phase2PatternPolicy().FindRule(
             fixture::kCatalogFixtureCheckpointMessageKind) == nullptr);
  const wire::MessageRule *fixtureRule =
      wire::Phase2CatalogFixturePolicy().FindRule(
          fixture::kCatalogFixtureCheckpointMessageKind);
  EXPECT(fixtureRule != nullptr);
  EXPECT(fixtureRule->payloadBytes == fixture::kCatalogFixtureCheckpointBytes);
  EXPECT(fixtureRule->descriptorCount == 0);
  EXPECT(fixture::EncodeCatalogFixtureCheckpoint(value, &bytes) ==
         Error::None);
  EXPECT(wire::LoadU32(bytes, 0) == 2);
  EXPECT(wire::LoadU32(bytes, 4) == 2);
  EXPECT(wire::LoadU64(bytes, 8) == 7);
  EXPECT(wire::LoadU64(bytes, 16) == 11);
  EXPECT(wire::LoadU64(bytes, 24) == 19);
  fixture::CatalogFixtureCheckpoint decoded;
  EXPECT(fixture::DecodeCatalogFixtureCheckpoint(bytes, true, &decoded) ==
         Error::None);
  EXPECT(decoded == value);
  EXPECT(fixture::DecodeCatalogFixtureCheckpoint(bytes, false, &decoded) ==
         Error::ModeDisabled);
  EXPECT(fixture::DecodeCatalogFixtureCheckpoint(
             std::span<const uint8_t>(bytes).first(bytes.size() - 1), true,
             &decoded) == Error::WrongSize);

  auto invalid = bytes;
  wire::StoreU32(invalid, 0, 3);
  EXPECT(fixture::DecodeCatalogFixtureCheckpoint(invalid, true, &decoded) ==
         Error::InvalidValue);
  invalid = bytes;
  wire::StoreU32(invalid, 4, 3);
  EXPECT(fixture::DecodeCatalogFixtureCheckpoint(invalid, true, &decoded) ==
         Error::InvalidPair);
  for (size_t offset : {size_t{8}, size_t{16}, size_t{24}}) {
    invalid = bytes;
    wire::StoreU64(invalid, offset, 0);
    EXPECT(fixture::DecodeCatalogFixtureCheckpoint(invalid, true, &decoded) ==
           Error::InvalidValue);
  }
}

void TestOutboxBackpressureAndInvalidation() {
  fixture::CatalogFixtureCheckpointOutbox outbox;
  const fixture::CatalogFixtureGeometryIdentity firstTarget{3, 5};
  const fixture::CatalogFixtureGeometryIdentity nextTarget{4, 6};
  const auto first = Checkpoint(Stage::FirstClick, {3, 5, 2});
  const auto conflict = Checkpoint(Stage::FirstClick, {3, 5, 3});
  EXPECT(outbox.Offer(first) == Error::InvalidTransition);
  EXPECT(outbox.BindTarget(firstTarget) == Error::None);
  EXPECT(outbox.Offer(first) == Error::None);
  EXPECT(outbox.Offer(first) == Error::None); // Exact duplicate is idempotent.
  EXPECT(outbox.Offer(conflict) == Error::Conflict);
  EXPECT(outbox.Peek() && *outbox.Peek() == first);
  EXPECT(outbox.Peek() && *outbox.Peek() == first); // Queue-full retry.
  EXPECT(outbox.ConfirmEnqueued(conflict) == Error::InvalidTransition);
  EXPECT(outbox.Peek() && *outbox.Peek() == first);
  EXPECT(outbox.BindTarget(nextTarget) == Error::None);
  EXPECT(outbox.Peek() == nullptr);
  EXPECT(outbox.staleInvalidations() == 1);
  EXPECT(outbox.Offer(first) == Error::Stale);
  const auto next = Checkpoint(Stage::RecoveredClick, {4, 6, 1});
  EXPECT(outbox.Offer(next) == Error::None);
  EXPECT(outbox.ConfirmEnqueued(next) == Error::None);
  EXPECT(outbox.Peek() == nullptr);
  EXPECT(outbox.Offer(next) == Error::None);
  EXPECT(outbox.Peek() == nullptr); // Confirmed duplicate is not re-enqueued.
  EXPECT(outbox.Offer(Checkpoint(Stage::RecoveredClick, {4, 6, 2})) ==
         Error::Conflict);
  const auto laterStage =
      Checkpoint(Stage::FreshClickAfterRecovery, {4, 6, 3});
  EXPECT(outbox.Offer(laterStage) == Error::None);
  EXPECT(outbox.Peek() && *outbox.Peek() == laterStage);
  EXPECT(outbox.ConfirmEnqueued(laterStage) == Error::None);
  EXPECT(outbox.RetireTarget(nextTarget) == Error::None);
  EXPECT(outbox.Offer(next) == Error::InvalidTransition);
  EXPECT(outbox.BindTarget(nextTarget) == Error::Stale);
  EXPECT(outbox.BindTarget({5, 7}) == Error::None);
}

void TestPresentationBeforeCompletion() {
  const fixture::CatalogFixtureGeometryIdentity target{9, 12};
  const fixture::CatalogFixtureFrameIdentity frame{9, 12, 4};
  fixture::CatalogFixtureCheckpointBarrier barrier(Stage::FirstClick, target);
  EXPECT(barrier.ObserveCommitAccepted(frame) == Error::None);
  EXPECT(barrier.ObserveInstalled(frame) == Error::None);
  EXPECT(barrier.ObserveCheckpoint(Checkpoint(Stage::FirstClick, frame)) ==
         Error::None);
  EXPECT(!barrier.ready());
  EXPECT(barrier.ObserveStageCompletion(Stage::FirstClick) == Error::None);
  EXPECT(barrier.ready());
  EXPECT(barrier.matchedIdentity() == frame);
}

void TestCompletionBeforePresentation() {
  const fixture::CatalogFixtureGeometryIdentity target{9, 12};
  const fixture::CatalogFixtureFrameIdentity frame{9, 12, 5};
  fixture::CatalogFixtureCheckpointBarrier barrier(Stage::RecoveredClick,
                                                   target);
  EXPECT(barrier.ObserveStageCompletion(Stage::RecoveredClick) == Error::None);
  EXPECT(barrier.ObserveCheckpoint(Checkpoint(Stage::RecoveredClick, frame)) ==
         Error::None);
  EXPECT(!barrier.ready());
  EXPECT(barrier.ObserveCommitAccepted(frame) == Error::None);
  EXPECT(!barrier.ready());
  EXPECT(barrier.ObserveInstalled(frame) == Error::None);
  EXPECT(barrier.ready());
}

void TestUnrelatedFrameAndConflictingCheckpoint() {
  const fixture::CatalogFixtureGeometryIdentity target{20, 30};
  const fixture::CatalogFixtureFrameIdentity unrelated{20, 30, 8};
  const fixture::CatalogFixtureFrameIdentity expected{20, 30, 9};
  fixture::CatalogFixtureCheckpointBarrier barrier(Stage::FirstClick, target);
  EXPECT(barrier.ObserveStageCompletion(Stage::FirstClick) == Error::None);
  EXPECT(barrier.ObserveCommitAccepted(unrelated) == Error::None);
  EXPECT(barrier.ObserveInstalled(unrelated) == Error::None);
  EXPECT(barrier.ObserveCheckpoint(Checkpoint(Stage::FirstClick, expected)) ==
         Error::None);
  EXPECT(!barrier.ready());
  EXPECT(barrier.ObserveCheckpoint(Checkpoint(Stage::FirstClick, expected)) ==
         Error::None);
  EXPECT(barrier.ObserveCheckpoint(
             Checkpoint(Stage::FirstClick, {20, 30, 10})) == Error::Conflict);
  EXPECT(!barrier.ready());
  EXPECT(barrier.ObserveCommitAccepted(expected) == Error::None);
  EXPECT(barrier.ObserveInstalled(expected) == Error::None);
  EXPECT(barrier.ready());
}

void TestSameSizeRevisionSupersession() {
  const fixture::CatalogFixtureGeometryIdentity oldTarget{31, 41};
  const fixture::CatalogFixtureGeometryIdentity newestTarget{32, 42};
  const fixture::CatalogFixtureFrameIdentity oldFrame{31, 41, 1};
  const fixture::CatalogFixtureFrameIdentity newestFrame{32, 42, 1};
  fixture::CatalogFixtureCheckpointBarrier barrier(
      Stage::FreshClickAfterRecovery, oldTarget);
  EXPECT(barrier.ObserveCommitAccepted(oldFrame) == Error::None);
  EXPECT(barrier.ObserveInstalled(oldFrame) == Error::None);
  EXPECT(barrier.ObserveCheckpoint(
             Checkpoint(Stage::FreshClickAfterRecovery, oldFrame)) ==
         Error::None);
  EXPECT(barrier.SupersedeTarget(newestTarget) == Error::None);
  EXPECT(barrier.ObserveStageCompletion(
             Stage::FreshClickAfterRecovery) == Error::None);
  EXPECT(barrier.ObserveCheckpoint(
             Checkpoint(Stage::FreshClickAfterRecovery, oldFrame)) ==
         Error::Stale);
  EXPECT(barrier.ObserveCommitAccepted(oldFrame) == Error::None);
  EXPECT(barrier.ObserveInstalled(oldFrame) == Error::None);
  EXPECT(!barrier.ready());
  EXPECT(barrier.ObserveCheckpoint(
             Checkpoint(Stage::FreshClickAfterRecovery, newestFrame)) ==
         Error::None);
  EXPECT(!barrier.ready());
  EXPECT(barrier.ObserveCommitAccepted(newestFrame) == Error::None);
  EXPECT(!barrier.ready());
  EXPECT(barrier.ObserveInstalled(newestFrame) == Error::None);
  EXPECT(barrier.ready());
}

void TestCaptureTransactionAndRetirement() {
  const fixture::CatalogFixtureGeometryIdentity target{51, 61};
  const fixture::CatalogFixtureFrameIdentity frame{51, 61, 7};
  fixture::CatalogFixtureCheckpointBarrier barrier(
      Stage::FreshClickAfterRecovery, target);
  EXPECT(barrier.ObserveStageCompletion(
             Stage::FreshClickAfterRecovery) == Error::None);
  EXPECT(barrier.ObserveCheckpoint(
             Checkpoint(Stage::FreshClickAfterRecovery, frame)) ==
         Error::None);
  EXPECT(barrier.ObserveCommitAccepted(frame) == Error::None);
  EXPECT(barrier.ObserveInstalled(frame) == Error::None);
  EXPECT(barrier.ready());
  EXPECT(barrier.PeekCapture() == frame);
  EXPECT(barrier.PeekCapture() == frame); // Queue-full retry is identical.
  EXPECT(barrier.ConfirmCaptureQueued({51, 61, 8}) ==
         Error::InvalidTransition);
  EXPECT(barrier.PeekCapture() == frame);
  EXPECT(barrier.ConfirmCaptureQueued(frame) == Error::None);
  EXPECT(barrier.captureQueued());
  EXPECT(!barrier.PeekCapture());
  EXPECT(barrier.ConfirmCaptureQueued(frame) == Error::InvalidTransition);
  EXPECT(barrier.ConfirmCaptureResult(frame, false) ==
         Error::InvalidTransition);
  EXPECT(!barrier.captureQueued());
  EXPECT(!barrier.captureCompleted());
  EXPECT(barrier.PeekCapture() == frame);
  EXPECT(barrier.ConfirmCaptureQueued(frame) == Error::None);
  EXPECT(barrier.ConfirmCaptureResult(frame, true) == Error::None);
  EXPECT(!barrier.captureQueued());
  EXPECT(barrier.captureCompleted());
  EXPECT(!barrier.PeekCapture());

  fixture::CatalogFixtureCheckpointBarrier retired(Stage::FirstClick,
                                                   target);
  EXPECT(retired.ObserveCheckpoint(Checkpoint(Stage::FirstClick, frame)) ==
         Error::None);
  EXPECT(retired.RetireTarget(target) == Error::None);
  EXPECT(retired.stale());
  EXPECT(retired.ObserveCommitAccepted(frame) == Error::Stale);
  EXPECT(retired.ObserveInstalled(frame) == Error::Stale);
  EXPECT(!retired.ready());
  EXPECT(!retired.PeekCapture());
}

void TestHistoricalInstallIsNotCaptureEligibility() {
  const fixture::CatalogFixtureGeometryIdentity target{62, 72};
  const fixture::CatalogFixtureFrameIdentity checkpointFrame{62, 72, 1};
  const fixture::CatalogFixtureFrameIdentity newerFrame{62, 72, 2};
  fixture::CatalogFixtureCheckpointBarrier barrier(Stage::RecoveredClick,
                                                   target);
  EXPECT(barrier.ObserveStageCompletion(Stage::RecoveredClick) == Error::None);
  EXPECT(barrier.ObserveCommitAccepted(checkpointFrame) == Error::None);
  EXPECT(barrier.ObserveInstalled(checkpointFrame) == Error::None);
  EXPECT(barrier.ObserveCommitAccepted(newerFrame) == Error::None);
  EXPECT(barrier.ObserveInstalled(newerFrame) == Error::None);
  EXPECT(barrier.ObserveCheckpoint(
             Checkpoint(Stage::RecoveredClick, checkpointFrame)) ==
         Error::None);
  EXPECT(barrier.ready()); // Historical stage causality is satisfied.
  EXPECT(barrier.matchedIdentity() == checkpointFrame);
  EXPECT(!barrier.PeekCapture()); // Current pixels belong to newerFrame.
  EXPECT(barrier.ObserveInstalled(checkpointFrame) == Error::None);
  EXPECT(!barrier.PeekCapture()); // Historical duplicate cannot resurrect F.
  EXPECT(!barrier.captureCompleted());
}

void TestQueuedCaptureReplacementCannotFalseAcknowledge() {
  const fixture::CatalogFixtureGeometryIdentity target{63, 73};
  const fixture::CatalogFixtureFrameIdentity checkpointFrame{63, 73, 1};
  const fixture::CatalogFixtureFrameIdentity replacementFrame{63, 73, 2};
  fixture::CatalogFixtureCheckpointBarrier barrier(Stage::FirstClick, target);
  EXPECT(barrier.ObserveStageCompletion(Stage::FirstClick) == Error::None);
  EXPECT(barrier.ObserveCheckpoint(
             Checkpoint(Stage::FirstClick, checkpointFrame)) == Error::None);
  EXPECT(barrier.ObserveCommitAccepted(checkpointFrame) == Error::None);
  EXPECT(barrier.ObserveInstalled(checkpointFrame) == Error::None);
  EXPECT(barrier.PeekCapture() == checkpointFrame);
  EXPECT(barrier.ConfirmCaptureQueued(checkpointFrame) == Error::None);
  EXPECT(barrier.ObserveCommitAccepted(replacementFrame) == Error::None);
  EXPECT(barrier.ObserveInstalled(replacementFrame) == Error::None);
  EXPECT(barrier.ConfirmCaptureResult(checkpointFrame, true) == Error::Stale);
  EXPECT(!barrier.captureQueued());
  EXPECT(!barrier.captureCompleted());
  EXPECT(!barrier.PeekCapture());
  EXPECT(barrier.ConfirmCaptureResult(replacementFrame, true) ==
         Error::InvalidTransition);
}

void TestBoundedInstalledCandidates() {
  const fixture::CatalogFixtureGeometryIdentity target{71, 81};
  fixture::CatalogFixtureCheckpointBarrier barrier(Stage::FirstClick, target);
  for (size_t index = 0;
       index < fixture::kMaximumCatalogFixtureInstallCandidates; index++) {
    EXPECT(barrier.ObserveCommitAccepted(
               {target.generation, target.revision, index + 1}) == Error::None);
    EXPECT(barrier.ObserveInstalled(
               {target.generation, target.revision, index + 1}) == Error::None);
  }
  EXPECT(barrier.ObserveCommitAccepted(
             {target.generation, target.revision,
              fixture::kMaximumCatalogFixtureInstallCandidates + 1}) ==
         Error::Capacity);
  EXPECT(barrier.ObserveInstalled(
             {target.generation, target.revision,
              fixture::kMaximumCatalogFixtureInstallCandidates + 1}) ==
         Error::Capacity);
}

void TestMainThreadCaptureIdentityGuard() {
  using yore::native::phase2::FrameCommit;
  using yore::native::phase2::helper::MainCommand;
  using yore::native::phase2::helper::MainCommandKind;
  using yore::native::phase2::helper::MatchesExactCheckpointCapture;
  using yore::native::phase2::helper::SurfaceIdentity;
  const SurfaceIdentity installedIdentity{81, 91};
  const FrameCommit installedCommit{81, 7, 2};
  MainCommand command;
  command.kind = MainCommandKind::CaptureCheckpoint;
  command.identity = installedIdentity;
  command.commit = installedCommit;
  EXPECT(MatchesExactCheckpointCapture(&installedIdentity, &installedCommit,
                                       91, command));
  command.commit.frameSequence = 8;
  EXPECT(!MatchesExactCheckpointCapture(&installedIdentity, &installedCommit,
                                        91, command));
  command.commit = installedCommit;
  command.identity.geometryRevision = 92;
  EXPECT(!MatchesExactCheckpointCapture(&installedIdentity, &installedCommit,
                                        92, command));
  command.identity = installedIdentity;
  EXPECT(!MatchesExactCheckpointCapture(&installedIdentity, &installedCommit,
                                        92, command));
  command.kind = MainCommandKind::CaptureView;
  EXPECT(!MatchesExactCheckpointCapture(&installedIdentity, &installedCommit,
                                        91, command));
}

} // namespace

int main() {
  TestCodecAndModeAdmission();
  TestOutboxBackpressureAndInvalidation();
  TestPresentationBeforeCompletion();
  TestCompletionBeforePresentation();
  TestUnrelatedFrameAndConflictingCheckpoint();
  TestSameSizeRevisionSupersession();
  TestCaptureTransactionAndRetirement();
  TestHistoricalInstallIsNotCaptureEligibility();
  TestQueuedCaptureReplacementCannotFalseAcknowledge();
  TestBoundedInstalledCandidates();
  TestMainThreadCaptureIdentityGuard();
  std::printf("{\"classification\":\"desktop-catalog-checkpoint-pass\","
              "\"assertions\":%zu}\n",
              assertions);
  return 0;
}
