#include <cstdio>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <ArkPluginLibrary/ArkPluginLibrary.h>
#include <ArkPluginLibrary/json.hpp>
#include "API/Ark/Ark.h"
#include "Commands/DestroyAllStructuresForTeamIdCommand.h"
#include "Commands/DestroyDinosForTeamIdCommand.h"
#include "Commands/DestroyMyDinoCommand.h"
#include "Commands/DestroyStructuresForTeamIdAtPositionCommand.h"
#include "Commands/DinoIdCommand.h"
#include "Commands/DoRespecCommand.h"
#include "Commands/DoRespecDinoCommand.h"
#include "Commands/FeedDinosForTeamIdCommand.h"
#include "Commands/MyDinoStatsCommand.h"
#include "Commands/DroppedEggsCommand.h"
#include "Commands/NextImprintCommand.h"
#include "Commands/ImprintOnCommand.h"
#include "Commands/SuicideCommand.h"

namespace
{
bool registrationStarted = false;
const char moduleAnchor = 0;

nlohmann::json ReadConfig()
{
	HMODULE module{};
	if (!GetModuleHandleExW(
		GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
		reinterpret_cast<LPCWSTR>(&moduleAnchor), &module))
		throw std::runtime_error("Could not locate the ImprovedCommands DLL");

	std::wstring filename(32768, L'\0');
	const auto length = GetModuleFileNameW(module, filename.data(), static_cast<DWORD>(filename.size()));
	if (!length || length >= filename.size())
		throw std::runtime_error("Could not read the ImprovedCommands DLL path");
	filename.resize(length);

	const auto directory = std::filesystem::path(filename).parent_path();
	std::ifstream file(directory / L"Config.json", std::ios::binary);
	if (!file.is_open())
		file.open(directory / L"config.json", std::ios::binary);
	if (!file.is_open())
		throw std::runtime_error("Could not open ImprovedCommands Config.json");

	auto config = nlohmann::json::parse(file);
	if (!config.is_object())
		throw std::runtime_error("ImprovedCommands Config.json must contain object settings");
	for (const auto* name : { "Commands", "Features" })
	{
		const auto entry = config.find(name);
		if (entry != config.end() && !entry->is_object())
			throw std::runtime_error(std::string("ImprovedCommands Config.json: ") + name + " must be an object");
	}

	return config;
}

void ReportInitializationFailure(const char* error) noexcept
{
	if (const auto& log = Log::GetLog())
	{
		try
		{
			log->error("ImprovedCommands initialization failed: {}", error);
			return;
		}
		catch (...) { }
	}
	std::fprintf(stderr, "ImprovedCommands initialization failed: %s\n", error);
	std::fflush(stderr);
}
}

void Load()
{
	Log::Get().Init("ImprovedCommands");
	auto config = ReadConfig();
	ConfigureSuicide(config);
	ArkLibrary::LoadCommandsAndFeatures(config);
	registrationStarted = true;

	auto& commands = ArkApi::GetCommands();

	// chat
	ArkLibrary::AddCommand(CommandName_MyDinoStats_Chat,
		[&commands](wchar_t* name) { commands.AddChatCommand(name, &MyDinoStatsChatCommand); });
	ArkLibrary::AddCommand(CommandName_DestroyMyDino_Chat,
		[&commands](wchar_t* name) { commands.AddChatCommand(name, &DestroyMyDinoChatCommand); });
	RegisterSuicideCommands();

	// console
	ArkLibrary::AddCommand(CommandName_DinoId_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &DinoIdConsoleCommand); });
	ArkLibrary::AddCommand(CommandName_DoRespec_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &DoRespecConsoleCommand); });
	ArkLibrary::AddCommand(CommandName_DoRespecDino_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &DoRespecDinoConsoleCommand); });
	ArkLibrary::AddCommand(CommandName_DestroyAllStructuresForTeamId_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &DestroyAllStructuresForTeamIdConsoleCommand); });
	ArkLibrary::AddCommand(CommandName_DestroyStructuresForTeamIdAtPosition_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &DestroyStructuresForTeamIdAtPositionConsoleCommand); });
	ArkLibrary::AddCommand(CommandName_DestroyDinosForTeamId_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &DestroyDinosForTeamIdConsoleCommand); });
	ArkLibrary::AddCommand(CommandName_DroppedEggs_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &DroppedEggsConsoleCommand); });
	ArkLibrary::AddCommand(CommandName_FeedDinosForTeamId_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &FeedDinosForTeamIdConsoleCommand); });
	ArkLibrary::AddCommand(CommandName_NextImprint_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &NextImprintConsoleCommand); });
	ArkLibrary::AddCommand(CommandName_ImprintOn_Console,
		[&commands](wchar_t* name) { commands.AddConsoleCommand(name, &ImprintOnConsoleCommand); });

	// rcon
	ArkLibrary::AddCommand(CommandName_DoRespec_Rcon,
		[&commands](wchar_t* name) { commands.AddRconCommand(name, &DoRespecRconCommand); });
	ArkLibrary::AddCommand(CommandName_DoRespecDino_Rcon,
		[&commands](wchar_t* name) { commands.AddRconCommand(name, &DoRespecDinoRconCommand); });
	ArkLibrary::AddCommand(CommandName_DestroyAllStructuresForTeamId_Rcon,
		[&commands](wchar_t* name) { commands.AddRconCommand(name, &DestroyAllStructuresForTeamIdRconCommand); });
	ArkLibrary::AddCommand(CommandName_DestroyStructuresForTeamIdAtPosition_Rcon,
		[&commands](wchar_t* name) { commands.AddRconCommand(name, &DestroyStructuresForTeamIdAtPositionRconCommand); });
	ArkLibrary::AddCommand(CommandName_DestroyDinosForTeamId_Rcon,
		[&commands](wchar_t* name) { commands.AddRconCommand(name, &DestroyDinosForTeamIdRconCommand); });
	ArkLibrary::AddCommand(CommandName_DroppedEggs_Rcon,
		[&commands](wchar_t* name) { commands.AddRconCommand(name, &DroppedEggsRconCommand); });
	ArkLibrary::AddCommand(CommandName_FeedDinosForTeamId_Rcon,
		[&commands](wchar_t* name) { commands.AddRconCommand(name, &FeedDinosForTeamIdRconCommand); });

	Log::GetLog()->info("ImprovedCommands initialized");
}

void Unload()
{
	if (!registrationStarted) return;
	registrationStarted = false;
	auto& commands = ArkApi::GetCommands();

	// chat
	ArkLibrary::RemoveCommand(CommandName_MyDinoStats_Chat, 
		[&commands](wchar_t* name) { commands.RemoveChatCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DestroyMyDino_Chat, 
		[&commands](wchar_t* name) { commands.RemoveChatCommand(name); });
	RemoveSuicideCommands();

	// console
	ArkLibrary::RemoveCommand(CommandName_DinoId_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DoRespec_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DoRespecDino_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DestroyAllStructuresForTeamId_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DestroyStructuresForTeamIdAtPosition_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DestroyDinosForTeamId_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DroppedEggs_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_FeedDinosForTeamId_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_NextImprint_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_ImprintOn_Console,
		[&commands](wchar_t* name) { commands.RemoveConsoleCommand(name); });

	// rcon
	ArkLibrary::RemoveCommand(CommandName_DoRespec_Rcon, 
		[&commands](wchar_t* name) { commands.RemoveRconCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DoRespecDino_Rcon,
		[&commands](wchar_t* name) { commands.RemoveRconCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DestroyAllStructuresForTeamId_Rcon, 
		[&commands](wchar_t* name) { commands.RemoveRconCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DestroyStructuresForTeamIdAtPosition_Rcon, 
		[&commands](wchar_t* name) { commands.RemoveRconCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DestroyDinosForTeamId_Rcon, 
		[&commands](wchar_t* name) { commands.RemoveRconCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_DroppedEggs_Rcon,
		[&commands](wchar_t* name) { commands.RemoveRconCommand(name); });
	ArkLibrary::RemoveCommand(CommandName_FeedDinosForTeamId_Rcon, 
		[&commands](wchar_t* name) { commands.RemoveRconCommand(name); });
}

extern "C" __declspec(dllexport) void Plugin_Init() noexcept
{
	try
	{
		Load();
	}
	catch (const std::exception& error)
	{
		ReportInitializationFailure(error.what());
		try { Unload(); } catch (...) { }
	}
	catch (...)
	{
		ReportInitializationFailure("Unknown exception");
		try { Unload(); } catch (...) { }
	}
}

extern "C" __declspec(dllexport) void Plugin_Unload() noexcept
{
	try { Unload(); } catch (...) { }
}
