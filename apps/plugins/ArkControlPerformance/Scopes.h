#pragma once

#include "Telemetry.h"

namespace Performance::Scopes {
void Start() noexcept;
Timings Drain() noexcept;
void Stop() noexcept;
}
