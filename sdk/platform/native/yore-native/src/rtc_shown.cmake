# Builds rtc_shown.cpp in place of libdatachannel's own capi.cpp, which it
# includes. The sources stay as pinned. For CMAKE_PROJECT_libdatachannel_INCLUDE.
set(YORE_RTC_SHOWN "${CMAKE_CURRENT_LIST_DIR}/rtc_shown.cpp")

function(yore_rtc_shown)
  foreach(target datachannel datachannel-static)
    get_target_property(sources ${target} SOURCES)
    set(kept ${sources})
    list(FILTER kept EXCLUDE REGEX "/src/capi\\.cpp$")
    list(LENGTH sources before)
    list(LENGTH kept after)
    math(EXPR removed "${before} - ${after}")
    if(NOT removed EQUAL 1)
      message(FATAL_ERROR "libdatachannel's capi.cpp is not where it was")
    endif()
    set_target_properties(${target} PROPERTIES SOURCES "${kept};${YORE_RTC_SHOWN}")
  endforeach()
endfunction()

cmake_language(DEFER CALL yore_rtc_shown)
