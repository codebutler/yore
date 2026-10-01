#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>

namespace yore::native::phase2::helper::acceptance {

// 0x10a and 0x10b are the accepted input batch/command pair. This fixture-only
// kind remains absent from every ordinary transport policy until a later
// explicitly enabled catalog-fixture integration admits it.
constexpr uint16_t kCatalogFixtureCheckpointMessageKind = 0x10c;
constexpr size_t kCatalogFixtureCheckpointBytes = 32;
constexpr uint16_t kCatalogFixtureCheckpointDescriptorCount = 0;
constexpr size_t kMaximumCatalogFixtureInstallCandidates = 8;

enum class CatalogFixtureCheckpointStage : uint32_t {
  FirstClick = 1,
  RecoveredClick = 2,
  FreshClickAfterRecovery = 4,
};

enum class CatalogFixtureSemanticState : uint32_t {
  FirstSevenSecondZero = 1,
  FirstSevenSecondEight = 2,
  FirstSevenSecondEightyNine = 3,
};

struct CatalogFixtureGeometryIdentity {
  uint64_t generation = 0;
  uint64_t revision = 0;
  bool operator==(const CatalogFixtureGeometryIdentity &) const = default;
};

struct CatalogFixtureFrameIdentity {
  uint64_t generation = 0;
  uint64_t revision = 0;
  uint64_t sequence = 0;
  bool operator==(const CatalogFixtureFrameIdentity &) const = default;
};

struct CatalogFixtureCheckpoint {
  CatalogFixtureCheckpointStage stage =
      CatalogFixtureCheckpointStage::FirstClick;
  CatalogFixtureSemanticState semanticState =
      CatalogFixtureSemanticState::FirstSevenSecondZero;
  CatalogFixtureFrameIdentity frame;
  bool operator==(const CatalogFixtureCheckpoint &) const = default;
};

enum class CatalogFixtureCheckpointError {
  None,
  ModeDisabled,
  WrongSize,
  InvalidValue,
  InvalidPair,
  InvalidTransition,
  Conflict,
  Capacity,
  Stale,
};

const char *CatalogFixtureCheckpointErrorName(
    CatalogFixtureCheckpointError error);

CatalogFixtureCheckpointError ValidateCatalogFixtureCheckpoint(
    const CatalogFixtureCheckpoint &value);
CatalogFixtureCheckpointError EncodeCatalogFixtureCheckpoint(
    const CatalogFixtureCheckpoint &value,
    std::array<uint8_t, kCatalogFixtureCheckpointBytes> *output);
CatalogFixtureCheckpointError DecodeCatalogFixtureCheckpoint(
    std::span<const uint8_t> input, bool catalogFixtureMode,
    CatalogFixtureCheckpoint *output);

/** Child-side single-value outbox. A refused transport enqueue leaves the
 * exact immutable checkpoint pending. Target replacement or retirement
 * explicitly stale-classifies and removes it. */
class CatalogFixtureCheckpointOutbox {
public:
  CatalogFixtureCheckpointError
  BindTarget(CatalogFixtureGeometryIdentity identity);
  CatalogFixtureCheckpointError Offer(CatalogFixtureCheckpoint value);
  const CatalogFixtureCheckpoint *Peek() const;
  CatalogFixtureCheckpointError
  ConfirmEnqueued(const CatalogFixtureCheckpoint &value);
  CatalogFixtureCheckpointError
  RetireTarget(CatalogFixtureGeometryIdentity identity);
  uint64_t staleInvalidations() const { return staleInvalidations_; }

private:
  std::optional<CatalogFixtureGeometryIdentity> target_;
  std::optional<CatalogFixtureCheckpoint> pending_;
  std::optional<CatalogFixtureCheckpoint> confirmed_;
  uint64_t highestGeneration_ = 0;
  uint64_t highestRevision_ = 0;
  uint64_t staleInvalidations_ = 0;
};

/** Helper-side exact stage barrier. It does not use frame counters. A stage is
 * ready only after its SDL completion, its exact Bun semantic checkpoint, and
 * installation of that checkpoint's exact frame identity have all occurred.
 */
class CatalogFixtureCheckpointBarrier {
public:
  CatalogFixtureCheckpointBarrier(CatalogFixtureCheckpointStage stage,
                                  CatalogFixtureGeometryIdentity target);

  CatalogFixtureCheckpointError
  ObserveStageCompletion(CatalogFixtureCheckpointStage stage);
  CatalogFixtureCheckpointError
  ObserveCheckpoint(const CatalogFixtureCheckpoint &checkpoint);
  CatalogFixtureCheckpointError
  ObserveCommitAccepted(CatalogFixtureFrameIdentity identity);
  CatalogFixtureCheckpointError
  ObserveInstalled(CatalogFixtureFrameIdentity identity);
  CatalogFixtureCheckpointError
  SupersedeTarget(CatalogFixtureGeometryIdentity identity);
  CatalogFixtureCheckpointError
  RetireTarget(CatalogFixtureGeometryIdentity identity);

  bool ready() const;
  bool stale() const { return stale_; }
  CatalogFixtureGeometryIdentity target() const { return target_; }
  std::optional<CatalogFixtureFrameIdentity> matchedIdentity() const;

  /** Capture queueing is a second transaction. A queue-full caller does not
   * confirm and receives the same identity again. */
  std::optional<CatalogFixtureFrameIdentity> PeekCapture() const;
  CatalogFixtureCheckpointError
  ConfirmCaptureQueued(CatalogFixtureFrameIdentity identity);
  /** Resolve the already-admitted capture command. A replacement between
   * queue admission and execution stale-classifies the command, clears its
   * pending ownership, and cannot acknowledge the old identity. */
  CatalogFixtureCheckpointError
  ConfirmCaptureResult(CatalogFixtureFrameIdentity identity,
                       bool exactPixelsCaptured);
  bool captureQueued() const { return queuedCapture_.has_value(); }
  bool captureCompleted() const { return completedCapture_.has_value(); }

private:
  bool HasAccepted(CatalogFixtureFrameIdentity identity) const;
  bool HasInstalled(CatalogFixtureFrameIdentity identity) const;
  CatalogFixtureCheckpointStage stage_;
  CatalogFixtureGeometryIdentity target_;
  std::array<CatalogFixtureFrameIdentity,
             kMaximumCatalogFixtureInstallCandidates>
      accepted_{};
  size_t acceptedCount_ = 0;
  std::array<CatalogFixtureFrameIdentity,
             kMaximumCatalogFixtureInstallCandidates>
      installed_{};
  size_t installedCount_ = 0;
  std::optional<CatalogFixtureCheckpoint> checkpoint_;
  std::optional<CatalogFixtureFrameIdentity> currentInstalled_;
  std::optional<CatalogFixtureFrameIdentity> queuedCapture_;
  std::optional<CatalogFixtureFrameIdentity> completedCapture_;
  bool stageCompleted_ = false;
  bool stale_ = false;
};

} // namespace yore::native::phase2::helper::acceptance
