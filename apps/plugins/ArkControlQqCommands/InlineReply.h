#pragma once

#include <Windows.h>
#include <wincrypt.h>

#include <charconv>
#include <optional>
#include <string>
#include <string_view>

namespace QqCommands {
inline std::optional<int> ParseBalance(std::string_view token) {
  if (token.empty() || token.size() > 10 || token.front() == '-') return {};
  int balance{};
  const auto [end, error] = std::from_chars(token.data(), token.data() + token.size(), balance);
  if (error != std::errc{} || end != token.data() + token.size()) return {};
  return balance;
}

inline std::string DecodeReply(std::string_view encoded) {
  if (encoded.empty() || encoded.size() > 4000 || encoded.size() % 4) return {};
  DWORD size = static_cast<DWORD>(encoded.size() / 4 * 3);
  std::string text(size, '\0');
  if (!CryptStringToBinaryA(encoded.data(), static_cast<DWORD>(encoded.size()),
       CRYPT_STRING_BASE64 | CRYPT_STRING_STRICT, reinterpret_cast<BYTE*>(text.data()),
       &size, nullptr, nullptr)) return {};
  text.resize(size);
  if (text.find('\0') != std::string::npos) return {};
  return text;
}
}
