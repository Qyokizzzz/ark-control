#include "InlineReply.h"

int main() {
  using namespace QqCommands;
  if (ParseBalance("0") != 0 || ParseBalance("2147483647") != 2147483647) return 1;
  for (auto invalid : {"", "-0", "-1", "1x", "1.2", "+1", " 2", "2147483648", "10000000000"})
    if (ParseBalance(invalid)) return 2;
  if (DecodeReply("6YeR5biBIQ==") != "金币!") return 3;
  for (auto invalid : {"", "F", "FFa", "00", "0x", "zz", "AAAA", "1-!!"})
    if (!DecodeReply(invalid).empty()) return 4;
  if (DecodeReply(std::string(4000, '1')).size() != 3000 ||
      !DecodeReply(std::string(4004, '1')).empty()) return 5;
}
