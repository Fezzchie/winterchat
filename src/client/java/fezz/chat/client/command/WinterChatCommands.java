package fezz.chat.client.command;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.StringArgumentType;
import fezz.chat.client.config.WinterChatConfig;
import fezz.chat.client.history.ChatHistory;
import fezz.chat.client.network.WinterChatConnection;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import net.fabricmc.fabric.api.client.command.v2.ClientCommandManager;
import net.fabricmc.fabric.api.client.command.v2.ClientCommandRegistrationCallback;
import net.fabricmc.fabric.api.client.command.v2.FabricClientCommandSource;
import net.minecraft.network.chat.Component;

public final class WinterChatCommands {
	private static final DateTimeFormatter TIME_FORMAT = DateTimeFormatter.ofPattern("HH:mm");

	private WinterChatCommands() {
	}

	public static void register(WinterChatConnection connection) {
		ClientCommandRegistrationCallback.EVENT.register((dispatcher, registryAccess) -> registerCommands(dispatcher, connection));
	}

	private static void registerCommands(
			CommandDispatcher<FabricClientCommandSource> dispatcher,
			WinterChatConnection connection) {
		var privateCommand = ClientCommandManager.literal("msg")
				.then(ClientCommandManager.argument("username", StringArgumentType.word())
						.then(ClientCommandManager.argument("message", StringArgumentType.greedyString())
								.executes(context -> {
									String username = StringArgumentType.getString(context, "username");
									String message = StringArgumentType.getString(context, "message");
									if (message.isBlank() || message.codePointCount(0, message.length()) > WinterChatConfig.MAX_MESSAGE_LENGTH) {
										return reply(context.getSource(), "Private messages must contain 1 to 256 characters.");
									}
									if (!connection.sendPrivateMessage(username, message)) {
										return reply(context.getSource(), "Connect before sending a private message.");
									}
									return 1;
								})));

		var root = ClientCommandManager.literal("wchat")
				.executes(context -> showHelp(context.getSource()))
				.then(ClientCommandManager.literal("help")
						.executes(context -> showHelp(context.getSource())))
				.then(ClientCommandManager.literal("connect")
						.executes(context -> {
							connection.connect();
							return reply(context.getSource(), "Connecting to the configured backend.");
						}))
				.then(ClientCommandManager.literal("disconnect")
						.executes(context -> {
							connection.disconnect();
							return reply(context.getSource(), "Disconnected.");
						}))
				.then(ClientCommandManager.literal("status")
						.executes(context -> {
							String configError = WinterChatConfig.loadError();
							String suffix = configError == null ? "" : " Configuration error: " + configError;
							return reply(context.getSource(), "Connection: " + connection.status() + "." + suffix);
						}))
				.then(ClientCommandManager.literal("room")
						.then(ClientCommandManager.argument("name", StringArgumentType.word())
								.executes(context -> {
									String room = StringArgumentType.getString(context, "name");
									if (!connection.joinRoom(room)) {
										return reply(context.getSource(), "Connect before joining a room.");
									}
									return 1;
								})))
				.then(ClientCommandManager.literal("list")
						.executes(context -> {
							if (!connection.requestPlayers()) {
								return reply(context.getSource(), "Connect before requesting the online list.");
							}
							return 1;
						}))
				.then(privateCommand)
				.then(ClientCommandManager.literal("history")
						.executes(context -> showHistory(context.getSource())));
		dispatcher.register(root);
	}

	private static int showHelp(FabricClientCommandSource source) {
		source.sendFeedback(Component.literal("[WinterChat] Type !message for global or room chat."));
		source.sendFeedback(Component.literal("/wchat connect | disconnect | status"));
		source.sendFeedback(Component.literal("/wchat room <name> | list | msg <username> <message> | history"));
		return 1;
	}

	private static int showHistory(FabricClientCommandSource source) {
		if (!ChatHistory.isAvailable()) {
			return reply(source, "Local history could not be saved. Check the game log.");
		}
		var entries = ChatHistory.latest(20);
		if (entries.isEmpty()) {
			return reply(source, "No WinterChat messages are stored yet.");
		}
		for (ChatHistory.Entry entry : entries) {
			String time = TIME_FORMAT.withZone(ZoneId.systemDefault()).format(entry.time());
			String prefix = entry.kind().startsWith("private") ? "[PM] " : "";
			source.sendFeedback(Component.literal("[WinterChat] [" + time + "] " + prefix + entry.sender() + ": " + entry.text()));
		}
		return 1;
	}

	private static int reply(FabricClientCommandSource source, String message) {
		source.sendFeedback(Component.literal("[WinterChat] " + message));
		return 1;
	}
}
