#pragma once
// Improv Wi-Fi Serial v1 responder for first-time USB setup.
// Runs strictly on the existing main task when the open setup AP is active and no Wi-Fi
// credentials are stored in NVS, incurring zero RAM and zero extra tasks in normal operation.

namespace daik {

void improv_serial_run() noexcept;

} // namespace daik
