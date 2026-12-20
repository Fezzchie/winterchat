package fezz.chat.client.config;

import java.io.IOException;
import java.io.Reader;
import java.io.Writer;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Properties;
import net.fabricmc.loader.api.FabricLoader;

public final class WinterChatConfig {
	public static final int MAX_MESSAGE_LENGTH = 256;
	private static final Properties PROPERTIES = new Properties();
	private static Path configFile;
	private static String loadError;

	private WinterChatConfig() {
	}

	public static void load() throws IOException {
		configFile = FabricLoader.getInstance().getConfigDir().resolve("winterchat.properties");
		Files.createDirectories(configFile.getParent());
		if (!Files.exists(configFile)) {
			PROPERTIES.setProperty("serverUrl", "");
			PROPERTIES.setProperty("autoConnect", "false");
			save();
		}

		PROPERTIES.clear();
		try (Reader reader = Files.newBufferedReader(configFile)) {
			PROPERTIES.load(reader);
		}
		loadError = null;
	}

	public static void recordLoadError(String message) {
		loadError = message;
	}

	public static String loadError() {
		return loadError;
	}

	public static URI serverUri() {
		String envUrl = System.getenv("WINTERCHAT_URL");
		String value = envUrl == null || envUrl.isBlank()
				? PROPERTIES.getProperty("serverUrl", "").trim()
				: envUrl.trim();
		if (value.isEmpty()) {
			return null;
		}

		URI uri = URI.create(value);
		String scheme = uri.getScheme();
		if (uri.getHost() == null || uri.getRawUserInfo() != null
				|| !("wss".equalsIgnoreCase(scheme)
						|| ("ws".equalsIgnoreCase(scheme) && isLoopback(uri.getHost())))) {
			throw new IllegalArgumentException("Use wss://, or ws:// only for localhost development.");
		}
		if (uri.getPath() == null || uri.getPath().isEmpty()) {
			try {
				return new URI(scheme, null, uri.getHost(), uri.getPort(), "/ws", null, null);
			} catch (java.net.URISyntaxException exception) {
				throw new IllegalArgumentException("Invalid WebSocket URL.", exception);
			}
		}
		return uri;
	}

	public static boolean isAutoConnect() {
		return Boolean.parseBoolean(PROPERTIES.getProperty("autoConnect", "false"));
	}

	private static boolean isLoopback(String host) {
		return host.equalsIgnoreCase("localhost") || host.equals("127.0.0.1") || host.equals("::1");
	}

	private static void save() throws IOException {
		try (Writer writer = Files.newBufferedWriter(configFile)) {
			PROPERTIES.store(writer, "WinterChat client settings");
		}
	}
}
