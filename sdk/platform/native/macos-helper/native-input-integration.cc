#include "native-input-integration.h"

#include "transport-core.h"

#include <algorithm>
#include <vector>

namespace yore::native::input::integration {

namespace wire = yore::native::transport;

bool CanActivateGeometry(const GeometryActivationCandidate &candidate) {
  return candidate.observationsEnabled && candidate.surfaceAccepted &&
         candidate.producerActive && candidate.expectedRevision != 0 &&
         candidate.expectedRevision == candidate.observedRevision &&
         candidate.expectedRevision == candidate.offerRevision &&
         candidate.surfaceGeneration != 0 &&
         candidate.surfaceGeneration == candidate.highestOfferedGeneration;
}

bool NativeInputIngress::TryPush(const RawValue &value) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (overflowed_)
    return false;
  if (count_ == values_.size()) {
    overflowed_ = true;
    return false;
  }
  values_[write_] = value;
  write_ = (write_ + 1) % values_.size();
  count_++;
  return true;
}

bool NativeInputIngress::TryPop(RawValue *value) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (!value || count_ == 0)
    return false;
  *value = values_[read_];
  values_[read_] = {};
  read_ = (read_ + 1) % values_.size();
  count_--;
  return true;
}

bool NativeInputIngress::overflowed() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return overflowed_;
}

size_t NativeInputIngress::size() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return count_;
}

CodecError EncodeTransportBatch(
    const InputBatch &batch,
    std::array<uint8_t, kTransportBatchPayloadBytes> *payload) {
  if (!payload)
    return CodecError::InvalidValue;
  std::vector<uint8_t> encoded;
  CodecError result = EncodeInputBatch(batch, &encoded);
  if (result != CodecError::None)
    return result;
  if (encoded.empty() || encoded.size() > kMaximumEncodedBatchBytes)
    return CodecError::CapacityExceeded;
  payload->fill(0);
  wire::StoreU32(*payload, 0, static_cast<uint32_t>(encoded.size()));
  std::copy(encoded.begin(), encoded.end(), payload->begin() + 4);
  return CodecError::None;
}

CodecError DecodeTransportBatch(std::span<const uint8_t> payload,
                                InputBatch *batch) {
  if (!batch || payload.size() != kTransportBatchPayloadBytes)
    return CodecError::WrongSize;
  const size_t encodedBytes = wire::LoadU32(payload, 0);
  if (encodedBytes < kInputBatchHeaderBytes + kInputRecordBytes ||
      encodedBytes > kMaximumEncodedBatchBytes)
    return CodecError::WrongSize;
  if (!std::all_of(payload.begin() + 4 + encodedBytes, payload.end(),
                   [](uint8_t value) { return value == 0; }))
    return CodecError::InvalidValue;
  return DecodeInputBatch(payload.subspan(4, encodedBytes), batch);
}

} // namespace yore::native::input::integration
