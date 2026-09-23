#include "phase2-pattern.h"

#include <bit>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <sys/wait.h>
#include <unistd.h>

#include <array>
#include <vector>

namespace phase2 = yore::native::phase2;
namespace wire = yore::native::transport;

namespace yore::native::phase2 {

struct PatternPoolTestAccess {
  static std::array<int, kSlotCount>
  OriginalDescriptors(const PatternPool &pool) {
    std::array<int, kSlotCount> result{};
    for (size_t index = 0; index < kSlotCount; index++)
      result[index] = pool.descriptors_[index].get();
    return result;
  }
};

} // namespace yore::native::phase2

namespace {

size_t assertions = 0;

[[noreturn]] void Fail(const char *expression, int line) {
  std::fprintf(stderr, "phase2-pattern assertion failed at line %d: %s\n", line,
               expression);
  std::exit(1);
}

#define EXPECT(value)                                                          \
  do {                                                                         \
    assertions++;                                                              \
    if (!(value))                                                              \
      Fail(#value, __LINE__);                                                  \
  } while (false)

size_t CountOpenDescriptors() {
  size_t count = 0;
  for (int descriptor = 0; descriptor < 1024; descriptor++)
    if (fcntl(descriptor, F_GETFD) >= 0 || errno != EBADF)
      count++;
  return count;
}

phase2::SurfaceOffer MakeOffer(uint64_t generation, uint32_t width,
                               uint32_t height, double scale) {
  phase2::SlotLayout layout;
  EXPECT(phase2::ComputeSlotLayout(width, height,
                                   static_cast<uint32_t>(getpagesize()),
                                   &layout) == phase2::CodecError::None);
  return {generation,
          generation,
          std::bit_cast<uint64_t>(static_cast<double>(width) / scale),
          std::bit_cast<uint64_t>(static_cast<double>(height) / scale),
          std::bit_cast<uint64_t>(scale),
          layout,
          phase2::kSlotCount};
}

void TestClosedLifecycleCodecs() {
  phase2::CodecError error = phase2::CodecError::IoError;
  std::vector<uint8_t> encoded = phase2::EncodeGeneration(7, &error);
  EXPECT(error == phase2::CodecError::None && encoded.size() == 8);
  uint64_t generation = 0;
  EXPECT(phase2::DecodeGeneration(encoded, &generation) ==
         phase2::CodecError::None);
  EXPECT(generation == 7);
  encoded[0] = 0;
  EXPECT(phase2::DecodeGeneration(encoded, &generation) ==
         phase2::CodecError::InvalidValue);

  phase2::SurfaceRejectValue reject{
      9, phase2::SurfaceRejectReason::CapacityExceeded};
  encoded = phase2::EncodeSurfaceReject(reject, &error);
  phase2::SurfaceRejectValue decodedReject;
  EXPECT(phase2::DecodeSurfaceReject(encoded, &decodedReject) ==
         phase2::CodecError::None);
  EXPECT(decodedReject.surfaceGeneration == 9 &&
         decodedReject.reason == phase2::SurfaceRejectReason::CapacityExceeded);
  encoded[15] = 1;
  EXPECT(phase2::DecodeSurfaceReject(encoded, &decodedReject) ==
         phase2::CodecError::InvalidValue);

  phase2::RetireRequestValue request{11,
                                     phase2::RetireReason::PendingCancelled};
  encoded = phase2::EncodeRetireRequest(request, &error);
  phase2::RetireRequestValue decodedRequest;
  EXPECT(phase2::DecodeRetireRequest(encoded, &decodedRequest) ==
         phase2::CodecError::None);
  EXPECT(decodedRequest.surfaceGeneration == 11 &&
         decodedRequest.reason == phase2::RetireReason::PendingCancelled);
}

void TestSharedPatternRoundTrip() {
  size_t descriptorsBefore = CountOpenDescriptors();
  {
    phase2::SurfaceOffer offer = MakeOffer(21, 96, 64, 2.0);
    phase2::PatternPool helper;
    std::string ioError;
    EXPECT(phase2::PatternPool::CreateHelperOwned(offer, &helper, &ioError) ==
           phase2::CodecError::None);
    EXPECT(helper.valid());
    EXPECT(helper.mappedBytes() ==
           offer.layout.mappingBytes * phase2::kSlotCount);

    std::vector<wire::OwnedDescriptor> transferred;
    EXPECT(helper.DuplicateDescriptors(&transferred, &ioError) ==
           phase2::CodecError::None);
    EXPECT(transferred.size() == phase2::kSlotCount);
    for (const wire::OwnedDescriptor &descriptor : transferred)
      EXPECT((fcntl(descriptor.get(), F_GETFD) & FD_CLOEXEC) != 0);

    phase2::PatternPool producer;
    EXPECT(phase2::PatternPool::AdoptTransferred(offer, &transferred, &producer,
                                                 &ioError) ==
           phase2::CodecError::None);
    EXPECT(transferred.empty());
    EXPECT(producer.valid());
    EXPECT(helper.MarkTransferred(&ioError) == phase2::CodecError::None);
    EXPECT(helper.MarkTransferred(&ioError) == phase2::CodecError::None);

    for (uint16_t slot = 0; slot < phase2::kSlotCount; slot++) {
      uint64_t sequence = 100 + slot;
      uint64_t producerChecksum = 0;
      EXPECT(
          producer.CopyPatternAndPublish(slot, sequence, &producerChecksum) ==
          phase2::CodecError::None);
      uint64_t actual = 0;
      uint64_t expected = 0;
      EXPECT(
          helper.VerifyPublishedPattern(slot, sequence, &actual, &expected) ==
          phase2::CodecError::None);
      EXPECT(actual == producerChecksum && actual == expected);
      EXPECT(helper.ResetReleased(slot, sequence) == phase2::CodecError::None);
      uint64_t nextChecksum = 0;
      EXPECT(
          producer.CopyPatternAndPublish(slot, sequence + 10, &nextChecksum) ==
          phase2::CodecError::None);
      EXPECT(nextChecksum != producerChecksum);
      EXPECT(helper.ResetReleased(slot, sequence + 10) ==
             phase2::CodecError::None);
    }
  }
  EXPECT(CountOpenDescriptors() == descriptorsBefore);
}

void TestOriginalDescriptorsAreCloseOnExec(const char *executable) {
  phase2::SurfaceOffer offer = MakeOffer(25, 64, 48, 1.0);
  phase2::PatternPool helper;
  std::string ioError;
  EXPECT(phase2::PatternPool::CreateHelperOwned(offer, &helper, &ioError) ==
         phase2::CodecError::None);
  std::array<int, phase2::kSlotCount> descriptors =
      phase2::PatternPoolTestAccess::OriginalDescriptors(helper);
  for (int descriptor : descriptors)
    EXPECT(descriptor >= 0 && (fcntl(descriptor, F_GETFD) & FD_CLOEXEC) != 0);

  pid_t child = fork();
  EXPECT(child >= 0);
  if (child == 0) {
    std::array<std::array<char, 24>, phase2::kSlotCount> values{};
    for (size_t index = 0; index < values.size(); index++)
      std::snprintf(values[index].data(), values[index].size(), "%d",
                    descriptors[index]);
    execl(executable, executable, "--expect-closed", values[0].data(),
          values[1].data(), values[2].data(), nullptr);
    _exit(127);
  }
  int status = 0;
  while (waitpid(child, &status, 0) < 0 && errno == EINTR) {
  }
  EXPECT(WIFEXITED(status) && WEXITSTATUS(status) == 0);
}

void TestAdoptionFailureClosesDescriptors() {
  size_t descriptorsBefore = CountOpenDescriptors();
  {
    phase2::SurfaceOffer offer = MakeOffer(31, 64, 48, 1.0);
    std::vector<wire::OwnedDescriptor> wrong;
    int pipes[2];
    EXPECT(pipe(pipes) == 0);
    close(pipes[1]);
    wrong.emplace_back(pipes[0]);
    for (size_t index = 1; index < phase2::kSlotCount; index++) {
      EXPECT(pipe(pipes) == 0);
      close(pipes[1]);
      wrong.emplace_back(pipes[0]);
    }
    phase2::PatternPool rejected;
    std::string ioError;
    EXPECT(phase2::PatternPool::AdoptTransferred(offer, &wrong, &rejected,
                                                 &ioError) ==
           phase2::CodecError::DescriptorType);
    EXPECT(wrong.empty());
    EXPECT(!rejected.valid());
  }
  EXPECT(CountOpenDescriptors() == descriptorsBefore);
}

} // namespace

int main(int argc, char **argv) {
  if (argc == 5 && std::strcmp(argv[1], "--expect-closed") == 0) {
    for (int index = 2; index < argc; index++) {
      char *end = nullptr;
      long descriptor = std::strtol(argv[index], &end, 10);
      if (!end || *end != '\0' || descriptor < 0 ||
          fcntl(static_cast<int>(descriptor), F_GETFD) >= 0 || errno != EBADF)
        return 2;
    }
    return 0;
  }
  TestClosedLifecycleCodecs();
  TestSharedPatternRoundTrip();
  TestOriginalDescriptorsAreCloseOnExec(argv[0]);
  TestAdoptionFailureClosesDescriptors();
  std::printf("{\"schema\":1,\"status\":\"pass\",\"assertions\":%zu,"
              "\"evidence\":[\"real-map-shared-roundtrip\","
              "\"cross-mapping-atomic-publication\","
              "\"deterministic-pattern-checksum\","
              "\"original-descriptors-cloexec\","
              "\"exec-inheritance-closed\","
              "\"adoption-failure-descriptor-cleanup\"]}\n",
              assertions);
  return 0;
}
