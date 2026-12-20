package fezz.chat.client;

import fezz.chat.WinterChat;
import fezz.chat.client.command.WinterChatCommands;
import fezz.chat.client.config.WinterChatConfig;
import fezz.chat.client.history.ChatHistory;
import fezz.chat.client.network.WinterChatConnection;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.message.v1.ClientSendMessageEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.Component;
import java.io.IOException;

public class WinterChatClient implements ClientModInitializer {
	private static WinterChatConnection connection;

	@Override
	public void onInitializeClient() {
		try {
			WinterChatConfig.load();
			ChatHistory.load();
		} catch (IOException exception) {
			WinterChat.LOGGER.error("Could not load WinterChat configuration or history", exception);
			WinterChatConfig.recordLoadError(exception.getMessage());
			ChatHistory.markUnavailable();
		}

		connection = new WinterChatConnection();
		ClientSendMessageEvents.ALLOW_CHAT.register(message -> {
			if (!message.startsWith("!")) {
				return true;
			}

			String text = message.substring(1);
			if (text.isBlank()) {
				showFeedback("Usage: !message");
				return false;
			}
			if (text.codePointCount(0, text.length()) > WinterChatConfig.MAX_MESSAGE_LENGTH) {
				showFeedback("WinterChat messages are limited to 256 characters.");
				return false;
			}
			if (!connection.sendChat(text)) {
				showFeedback("WinterChat is not connected. Use /wchat connect.");
			}
			return false;
		});

		WinterChatCommands.register(connection);
		if (WinterChatConfig.isAutoConnect()) {
			connection.connect();
		}
	}

	public static void showFeedback(String message) {
		Minecraft.getInstance().execute(() -> {
			Minecraft client = Minecraft.getInstance();
			if (client.gui != null) {
				client.gui.getChat().addMessage(Component.literal("[WinterChat] " + message));
			}
		});
	}
}