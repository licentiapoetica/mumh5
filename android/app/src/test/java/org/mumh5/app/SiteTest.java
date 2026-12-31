package org.mumh5.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class SiteTest {
    private static String parse(String text) { return Site.parse(text, false); }

    @Test
    public void completesWhatWasTyped() {
        assertEquals("https://mumh5.example.com/", parse(" mumh5.example.com "));
        assertEquals("https://mumh5.example.com/", parse("HTTPS://Mumh5.Example.com/index.html?x=1#y"));
        assertEquals("https://example.com:8443/voice/", parse("example.com:8443/voice"));
        assertEquals("https://example.com/", parse("https://example.com:443"));
        assertEquals("https://xn--mnchen-3ya.example/", parse("münchen.example"));
        assertEquals("https://[::1]:8443/", parse("https://[::1]:8443"));
    }

    @Test
    public void refusesOtherAddresses() {
        for (String s : new String[] { "", "  ", "https://", "http://example.com", "file:///sdcard/x", "javascript://x/",
            "https://user:pass@example.com", "https://example.com@evil.example", "two words.com", "https://a_b.example", "example.com:0", "example.com:99999" }) {
            assertNull(s, parse(s));
        }
    }

    @Test
    public void plainHttpOnlyOnThisDeviceInDebugBuilds() {
        assertEquals("http://localhost:8080/", Site.parse("http://localhost:8080", true));
        assertNull(Site.parse("http://localhost:8080", false));
        assertNull(Site.parse("http://localhost.example.com", true));
    }

    @Test
    public void splitsOriginAndPath() {
        assertEquals("https://example.com:8443", Site.origin("https://example.com:8443/voice/"));
        assertEquals("/voice/", Site.path("https://example.com:8443/voice/"));
        assertEquals("/", Site.path("https://example.com/"));
    }
}
