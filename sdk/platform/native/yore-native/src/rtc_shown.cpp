// The certificate a connection was really shown.
//
// libdatachannel's C interface has no word for it, and its C++ interface has
// (PeerConnection::remoteFingerprint). The connections behind the C
// interface's ids are private to its capi.cpp, so this file is that one with a
// function more, and rtc_shown.cmake builds it in its place.

#include "capi.cpp"

// "sha-256 AA:BB:…", or "" for a connection that was shown none. It is the
// other end's own only once the connection is connected: the library notes it
// during the handshake. Returns the size with the terminating zero, or an
// RTC_ERR code.
extern "C" RTC_C_EXPORT int yrtc_shown_certificate(int pc, char *buffer, int size) {
	return wrap([&] {
		auto shown = getPeerConnection(pc)->remoteFingerprint();
		return copyAndReturn(shown.value.empty()
		                         ? string()
		                         : CertificateFingerprint::AlgorithmIdentifier(shown.algorithm) +
		                               " " + shown.value,
		                     buffer, size);
	});
}
