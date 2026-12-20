package fezz.chat.client.network;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import fezz.chat.WinterChat;
import fezz.chat.client.WinterChatClient;
import fezz.chat.client.config.WinterChatConfig;
import fezz.chat.client.history.ChatHistory;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import net.minecraft.client.Minecraft;
import net.minecraft.client.User;

public final class WinterChatConnection {
	private final HttpClient httpClient = HttpClient.newHttpClient();
	private final ScheduledExecutorService reconnectExecutor = Executors.newSingleThreadScheduledExecutor(runnable -> {
		Thread thread = new Thread(runnable, "WinterChat-Reconnect");
		thread.setDaemon(true);
		return thread;
	});
	private final Set<String> seenMessageIds = new LinkedHashSet<>();
	private final AtomicBoolean reconnectScheduled = new AtomicBoolean();
	private volatile WebSocket socket;
	private volatile String state = "Disconnected";
	private volatile String lastError = "";
	private volatile boolean manuallyDisconnected = true;
	private volatile int reconnectAttempt;
	private volatile long connectionGeneration;

	public synchronized void connect() {
		manuallyDisconnected = false;
		if (state.equals("Connecting") || state.equals("Authenticating") || state.equals("Connected")) {
			return;
		}
		try {
			WinterChatConfig.load();
		} catch (IOException exception) {
			WinterChatConfig.recordLoadError(exception.getMessage());
			lastError = "Could not read config/winterchat.properties";
			state = "Disconnected";
			WinterChat.LOGGER.error("Could not reload WinterChat configuration", exception);
			WinterChatClient.showFeedback(lastError);
			return;
		}
		openSocket(++connectionGeneration);
	}

	public synchronized void disconnect() {
		manuallyDisconnected = true;
		connectionGeneration++;
		reconnectScheduled.set(false);
		WebSocket current = socket;
		socket = null;
		state = "Disconnected";
		if (current != null) {
			current.sendClose(WebSocket.NORMAL_CLOSURE, "Client disconnected");
		}
	}

	public String status() {
		String result = state;
		if (!lastError.isBlank()) {
			result += " (" + lastError + ")";
		}
		return result;
	}

	public boolean sendChat(String text) {
		return sendMessage("chat", text, null);
	}

	public boolean sendPrivateMessage(String username, String text) {
		return sendMessage("private", text, username);
	}

	public boolean joinRoom(String room) {
		JsonObject request = new JsonObject();
		request.addProperty("type", "room.join");
		request.addProperty("room", room);
		return send(request);
	}

	public boolean requestPlayers() {
		JsonObject request = new JsonObject();
		request.addProperty("type", "players.list");
		return send(request);
	}

	private boolean sendMessage(String type, String text, String recipient) {
		JsonObject request = new JsonObject();
		request.addProperty("type", type);
		request.addProperty("messageId", UUID.randomUUID().toString());
		request.addProperty("text", text);
		if (recipient != null) {
			request.addProperty("username", recipient);
		}
		return send(request);
	}

	private boolean send(JsonObject request) {
		WebSocket current = socket;
		if (!state.equals("Connected") || current == null) {
			return false;
		}
		current.sendText(request.toString(), true).exceptionally(exception -> {
			WinterChat.LOGGER.warn("Could not send WinterChat message: {}", exception.getMessage());
			return null;
		});
		return true;
	}

	private void openSocket(long generation) {
		URI uri;
		try {
			uri = WinterChatConfig.serverUri();
		} catch (IllegalArgumentException exception) {
			lastError = exception.getMessage();
			state = "Disconnected";
			WinterChatClient.showFeedback("Invalid server URL: " + lastError);
			return;
		}
		if (uri == null) {
			lastError = WinterChatConfig.loadError() == null
					? "Set serverUrl in config/winterchat.properties"
					: "Configuration could not be loaded";
			state = "Disconnected";
			WinterChatClient.showFeedback(lastError);
			return;
		}

		state = reconnectAttempt == 0 ? "Connecting" : "Reconnecting";
		lastError = "";
		httpClient.newWebSocketBuilder()
				.connectTimeout(Duration.ofSeconds(10))
				.buildAsync(uri, new Listener(generation))
				.whenComplete((connectedSocket, error) -> {
					if (error != null) {
						handleDisconnect(generation, error.getMessage());
					} else if (generation == connectionGeneration && !manuallyDisconnected) {
						socket = connectedSocket;
					} else {
						connectedSocket.sendClose(WebSocket.NORMAL_CLOSURE, "Stale connection");
					}
				});
	}

	private void authenticateMojang(long generation, String serverId) {
		User user = Minecraft.getInstance().getUser();
		if (user == null || user.getAccessToken() == null || user.getProfileId() == null) {
			handleDisconnect(generation, "Minecraft account session is unavailable");
			return;
		}

		JsonObject join = new JsonObject();
		join.addProperty("accessToken", user.getAccessToken());
		join.addProperty("selectedProfile", user.getProfileId().toString().replace("-", ""));
		join.addProperty("serverId", serverId);
		HttpRequest request = HttpRequest.newBuilder(URI.create("https://sessionserver.mojang.com/session/minecraft/join"))
				.timeout(Duration.ofSeconds(10))
				.header("Content-Type", "application/json")
				.POST(HttpRequest.BodyPublishers.ofString(join.toString(), StandardCharsets.UTF_8))
				.build();
		httpClient.sendAsync(request, HttpResponse.BodyHandlers.discarding())
				.whenComplete((response, error) -> {
					if (generation != connectionGeneration || manuallyDisconnected) {
						return;
					}
					if (error != null || response.statusCode() < 200 || response.statusCode() >= 300) {
						handleDisconnect(generation, "Minecraft session verification failed; sign in again if needed");
						return;
					}

					sendProof(generation, user.getName(), serverId);
				});
	}

	private void authenticateOffline(long generation, String serverId) {
		User user = Minecraft.getInstance().getUser();
		if (user == null || user.getName() == null || user.getName().isBlank()) {
			handleDisconnect(generation, "Minecraft profile name is unavailable");
			return;
		}
		sendProof(generation, user.getName(), serverId);
	}

	private void sendProof(long generation, String username, String serverId) {
		JsonObject proof = new JsonObject();
		proof.addProperty("type", "auth.proof");
		proof.addProperty("username", username);
		proof.addProperty("serverId", serverId);
		WebSocket current = socket;
		if (current != null && generation == connectionGeneration) {
			current.sendText(proof.toString(), true);
		}
	}

	private void onMessage(JsonObject message, long generation) {
		String type = string(message, "type");
		switch (type) {
			case "auth.challenge" -> {
				state = "Authenticating";
				String authMode = string(message, "authMode");
				if (authMode.equals("mojang")) {
					authenticateMojang(generation, string(message, "serverId"));
				} else if (authMode.equals("offline")) {
					authenticateOffline(generation, string(message, "serverId"));
				} else {
					handleDisconnect(generation, "Backend selected an unsupported authentication mode");
				}
			}
			case "auth.ok" -> {
				String authMode = string(message, "authMode");
				User user = Minecraft.getInstance().getUser();
				if (user == null) {
					handleDisconnect(generation, "Minecraft profile is unavailable");
					return;
				}
				if (authMode.equals("mojang")) {
					UUID expected = user.getProfileId();
					if (expected == null || !expected.toString().equalsIgnoreCase(string(message, "uuid"))) {
						handleDisconnect(generation, "Verified account did not match the active Minecraft profile");
						return;
					}
				} else if (authMode.equals("offline")) {
					String expectedUsername = user.getName();
					if (expectedUsername == null
							|| !expectedUsername.equalsIgnoreCase(string(message, "username"))) {
						handleDisconnect(generation, "Backend returned a different offline username");
						return;
					}
				} else {
					handleDisconnect(generation, "Backend returned an unsupported authentication mode");
					return;
				}
				state = "Connected";
				lastError = "";
				reconnectAttempt = 0;
				String verificationNotice = authMode.equals("offline")
						? " (offline username is unverified)"
						: "";
				WinterChatClient.showFeedback("Connected as " + string(message, "username")
						+ verificationNotice + " in room " + string(message, "room") + ".");
			}
			case "chat" -> {
				String id = string(message, "messageId");
				if (!remember(id)) {
					return;
				}
				String room = string(message, "room");
				String sender = string(message, "username");
				String text = string(message, "text");
				String prefix = room.equals("global") ? "" : "[" + room + "] ";
				display(prefix + sender + ": " + text);
				ChatHistory.append("chat", sender, text);
			}
			case "chat.ack" -> {
				String id = string(message, "messageId");
				if (!remember(id)) {
					return;
				}
				String room = string(message, "room");
				String text = string(message, "text");
				String username = Minecraft.getInstance().getUser().getName();
				String prefix = room.equals("global") ? "" : "[" + room + "] ";
				display(prefix + username + ": " + text);
				ChatHistory.append("chat", username, text);
			}
			case "private" -> {
				String id = string(message, "messageId");
				if (!remember(id)) {
					return;
				}
				String sender = string(message, "username");
				String text = string(message, "text");
				display("[PM] " + sender + " -> you: " + text);
				ChatHistory.append("private-in", sender, text);
			}
			case "private.ack" -> {
				String id = string(message, "messageId");
				if (!remember(id)) {
					return;
				}
				String recipient = string(message, "username");
				String text = string(message, "text");
				display("[PM] you -> " + recipient + ": " + text);
				ChatHistory.append("private-out", recipient, text);
			}
			case "players.list" -> showPlayers(message);
			case "room.joined" -> display("Joined room " + string(message, "room") + ".");
			case "error" -> display("Error: " + string(message, "message"));
			default -> WinterChat.LOGGER.warn("Ignoring unknown WinterChat frame type: {}", type);
		}
	}

	private void showPlayers(JsonObject message) {
		var players = message.getAsJsonArray("players");
		if (players == null || players.isEmpty()) {
			display("No WinterChat players are online in this room.");
			return;
		}
		String names = players.asList().stream()
				.map(JsonElement::getAsString)
				.sorted(String.CASE_INSENSITIVE_ORDER)
				.collect(java.util.stream.Collectors.joining(", "));
		display("Online in WinterChat: " + names);
	}

	private synchronized boolean remember(String id) {
		if (id.isBlank() || !seenMessageIds.add(id)) {
			return false;
		}
		if (seenMessageIds.size() > 1024) {
			var iterator = seenMessageIds.iterator();
			iterator.next();
			iterator.remove();
		}
		return true;
	}

	private void display(String text) {
		WinterChatClient.showFeedback(text);
	}

	private void handleDisconnect(long generation, String reason) {
		synchronized (this) {
			if (generation != connectionGeneration || manuallyDisconnected) {
				return;
			}
			socket = null;
			state = "Disconnected";
			lastError = reason == null || reason.isBlank() ? "Connection lost" : reason;
			scheduleReconnect(generation);
		}
	}

	private void scheduleReconnect(long generation) {
		if (!reconnectScheduled.compareAndSet(false, true) || manuallyDisconnected) {
			return;
		}
		int delay = Math.min(60, 1 << Math.min(reconnectAttempt, 6));
		reconnectAttempt++;
		reconnectExecutor.schedule(() -> {
			reconnectScheduled.set(false);
			if (generation == connectionGeneration && !manuallyDisconnected) {
				openSocket(generation);
			}
		}, delay, TimeUnit.SECONDS);
	}

	private static String string(JsonObject object, String key) {
		JsonElement value = object.get(key);
		return value == null || value.isJsonNull() ? "" : value.getAsString();
	}

	private final class Listener implements WebSocket.Listener {
		private final long generation;
		private final StringBuilder fragments = new StringBuilder();

		private Listener(long generation) {
			this.generation = generation;
		}

		@Override
		public void onOpen(WebSocket webSocket) {
			if (generation != connectionGeneration || manuallyDisconnected) {
				webSocket.sendClose(WebSocket.NORMAL_CLOSURE, "Stale connection");
				return;
			}
			socket = webSocket;
			webSocket.request(1);
		}

		@Override
		public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
			synchronized (fragments) {
				fragments.append(data);
				if (last) {
					try {
						JsonElement parsed = JsonParser.parseString(fragments.toString());
						if (parsed.isJsonObject()) {
							onMessage(parsed.getAsJsonObject(), generation);
						}
					} catch (RuntimeException exception) {
						WinterChat.LOGGER.warn("Ignoring malformed WinterChat server frame");
					}
					fragments.setLength(0);
				}
			}
			webSocket.request(1);
			return CompletableFuture.completedFuture(null);
		}

		@Override
		public CompletionStage<?> onBinary(WebSocket webSocket, ByteBuffer data, boolean last) {
			webSocket.request(1);
			return CompletableFuture.completedFuture(null);
		}

		@Override
		public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
			handleDisconnect(generation, reason);
			return CompletableFuture.completedFuture(null);
		}

		@Override
		public void onError(WebSocket webSocket, Throwable error) {
			handleDisconnect(generation, error.getMessage());
		}
	}
}
