#pragma once

#include <node_api.h>

#include <atomic>

namespace yore::native::phase2::addon {

napi_value OpenPatternTransport(napi_env env, napi_callback_info info,
                                std::atomic<bool> *processClaimed);

} // namespace yore::native::phase2::addon
