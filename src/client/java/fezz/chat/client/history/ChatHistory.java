package fezz.chat.client.history;

import fezz.chat.WinterChat;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Deque;
import java.util.List;
import net.fabricmc.loader.api.FabricLoader;

public final class ChatHistory {
	private static final int MAX_ENTRIES = 1000;
	private static final Deque<Entry> ENTRIES = new ArrayDeque<>();
	private static Path historyFile;
	private static volatile boolean available = true;

	private ChatHistory() {
	}

	public static synchronized void load() throws IOException {
		historyFile = FabricLoader.getInstance().getConfigDir().resolve("winterchat-history.tsv");
		Files.createDirectories(historyFile.getParent());
		if (!Files.exists(historyFile)) {
			Files.createFile(historyFile);
			return;
		}

		List<String> lines = Files.readAllLines(historyFile, StandardCharsets.UTF_8);
		int start = Math.max(0, lines.size() - MAX_ENTRIES);
		for (int index = start; index < lines.size(); index++) {
			String[] fields = lines.get(index).split("\\t", 4);
			if (fields.length == 4) {
				try {
					ENTRIES.addLast(new Entry(
							Instant.ofEpochMilli(Long.parseLong(fields[0])),
							fields[1],
							decode(fields[2]),
							decode(fields[3])));
				} catch (IllegalArgumentException exception) {
					WinterChat.LOGGER.warn("Skipping malformed WinterChat history row {}", index + 1);
				}
			}
		}
		while (ENTRIES.size() > MAX_ENTRIES) {
			ENTRIES.removeFirst();
		}
	}

	public static synchronized void markUnavailable() {
		available = false;
	}

	public static synchronized void append(String kind, String sender, String text) {
		if (!available || historyFile == null) {
			return;
		}
		Entry entry = new Entry(Instant.now(), kind, sender, text);
		ENTRIES.addLast(entry);
		try {
			if (ENTRIES.size() > MAX_ENTRIES) {
				ENTRIES.removeFirst();
				persist();
			} else {
				Files.writeString(historyFile, serialize(entry), StandardCharsets.UTF_8,
						StandardOpenOption.CREATE, StandardOpenOption.APPEND);
			}
		} catch (IOException exception) {
			available = false;
			WinterChat.LOGGER.error("Could not save WinterChat chat history", exception);
		}
	}

	public static synchronized List<Entry> latest(int count) {
		List<Entry> result = new ArrayList<>(Math.min(count, ENTRIES.size()));
		var iterator = ENTRIES.descendingIterator();
		while (iterator.hasNext() && result.size() < count) {
			result.add(iterator.next());
		}
		java.util.Collections.reverse(result);
		return result;
	}

	public static boolean isAvailable() {
		return available;
	}

	private static void persist() throws IOException {
		StringBuilder content = new StringBuilder();
		for (Entry entry : ENTRIES) {
			content.append(serialize(entry));
		}
		Files.writeString(historyFile, content, StandardCharsets.UTF_8);
	}

	private static String serialize(Entry entry) {
		return entry.time().toEpochMilli() + "\t" + entry.kind() + "\t"
				+ encode(entry.sender()) + "\t" + encode(entry.text()) + "\n";
	}

	private static String encode(String value) {
		return Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8));
	}

	private static String decode(String value) {
		return new String(Base64.getDecoder().decode(value), StandardCharsets.UTF_8);
	}

	public record Entry(Instant time, String kind, String sender, String text) {
	}
}
