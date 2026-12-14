#pragma once

#include "Telemetry.h"

namespace Performance::Scopes {
void Start() noexcept;
const Timings& Live() noexcept;
Timings Drain() noexcept;
void Stop() noexcept;
}
