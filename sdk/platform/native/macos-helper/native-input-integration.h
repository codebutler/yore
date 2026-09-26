#pragma once

#include "native-input-codec.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <span>

namespace yore::native::input::integration {

constexpr uint16_t kInputBatchMessageKind = 0x10a;
constexpr uint16_t kInputCommandMessageKind = 0x10b;
constexpr size_t kMaximumEncodedBatchBytes =
    kInputBatchHeaderBytes + kMaximumInputBatchEntries * kInputRecordBytes;
constexpr size_t kTransportBatchPayloadBytes = 4 + kMaximumEncodedBatchBytes;

enum class RawKind : uint16_t {
  Geometry = 1,
  Pointer = 2,
  Wheel = 3,
  Key = 4,
  Focus = 5,
  Capture = 6,
  Loss = 7,
};

/** Main-thread SDL facts before sequence/epoch admission. This remains a
 * fixed, text-free value; the supervisor is the sole coordinator owner. */
struct RawValue {
  RawKind kind = RawKind::Focus;
  uint64_t timestampNanoseconds = 0;
  GeometryIdentity geometry;
  PointerValue pointer;
  WheelValue wheel;
  KeyValue key;
  bool focused = false;
  CaptureValue capture;
  LossReason loss = LossReason::SessionInterrupted;
};

struct GeometryActivationCandidate {
  uint64_t expectedRevision = 0;
  uint64_t observedRevision = 0;
  uint64_t offerRevision = 0;
  uint64_t surfaceGeneration = 0;
  uint64_t highestOfferedGeneration = 0;
  bool observationsEnabled = false;
  bool surfaceAccepted = false;
  bool producerActive = false;
};

/** Mechanical identity gate used by the addon immediately before asking the
 * Bun coordinator to create an activation command. Dimensions are
 * intentionally irrelevant: an equal-size resize still has a new revision. */
bool CanActivateGeometry(const GeometryActivationCandidate &candidate);

/** Fixed main-to-supervisor ingress. Overflow poisons the ingress because it
 * occurs before physical pressed-state accounting and cannot honestly claim
 * a recoverable all-released snapshot. */
class NativeInputIngress {
public:
  static constexpr size_t kCapacity = 256;
  static constexpr size_t kMaximumBytes = kCapacity * sizeof(RawValue);

  bool TryPush(const RawValue &value);
  bool TryPop(RawValue *value);
  bool overflowed() const;
  size_t size() const;

private:
  mutable std::mutex mutex_;
  std::array<RawValue, kCapacity> values_{};
  size_t read_ = 0;
  size_t write_ = 0;
  size_t count_ = 0;
  bool overflowed_ = false;
};

CodecError
EncodeTransportBatch(const InputBatch &batch,
                     std::array<uint8_t, kTransportBatchPayloadBytes> *payload);
CodecError DecodeTransportBatch(std::span<const uint8_t> payload,
                                InputBatch *batch);

} // namespace yore::native::input::integration
