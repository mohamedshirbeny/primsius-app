package com.primsius.companion;

import org.junit.Test;
import static org.junit.Assert.*;

public class CompanionProtocolTest {
    @Test public void acceptsPrivateIpv4RangesOnly() {
        assertTrue(CompanionProtocol.isPrivateIpv4("10.2.3.4"));
        assertTrue(CompanionProtocol.isPrivateIpv4("172.16.0.1"));
        assertTrue(CompanionProtocol.isPrivateIpv4("172.31.255.255"));
        assertTrue(CompanionProtocol.isPrivateIpv4("192.168.1.20"));
        assertTrue(CompanionProtocol.isPrivateIpv4("169.254.12.34"));
        assertFalse(CompanionProtocol.isPrivateIpv4("172.32.0.1"));
        assertFalse(CompanionProtocol.isPrivateIpv4("192.167.1.1"));
        assertFalse(CompanionProtocol.isPrivateIpv4("127.0.0.1"));
        assertFalse(CompanionProtocol.isPrivateIpv4("8.8.8.8"));
        assertFalse(CompanionProtocol.isPrivateIpv4("192.168.1.256"));
        assertFalse(CompanionProtocol.isPrivateIpv4("192.168.01.2"));
    }

    @Test public void acceptsHttpsPrivateLiteralWithOptionalPort() {
        CompanionProtocol.Endpoint endpoint = CompanionProtocol.parseEndpoint(" https://192.168.1.20:5116/ ");
        assertEquals("https://192.168.1.20:5116", endpoint.origin);
        assertEquals(5116, endpoint.port);
        assertEquals("https://10.0.0.2", CompanionProtocol.parseEndpoint("https://10.0.0.2").origin);
    }

    @Test public void rejectsPublicHttpCredentialsPathsQueriesAndBadPorts() {
        String[] invalid = {
                "http://192.168.1.20:5116",
                "https://8.8.8.8:5116",
                "https://user@192.168.1.20:5116",
                "https://192.168.1.20:5116/pair",
                "https://192.168.1.20:5116/?token=x",
                "https://192.168.1.20:70000"
        };
        for (String value : invalid) {
            try {
                CompanionProtocol.parseEndpoint(value);
                fail("Expected rejection for " + value);
            } catch (IllegalArgumentException expected) { }
        }
    }

    @Test public void coordinatesAreLimitedToFiveDigitsAndAndroidRange() {
        assertEquals(0, CompanionProtocol.coordinate("0", "X"));
        assertEquals(32767, CompanionProtocol.coordinate("32767", "Y"));
        for (String value : new String[] { "-1", "32768", "1.5", "999999", "" }) {
            try {
                CompanionProtocol.coordinate(value, "X");
                fail("Expected rejection for " + value);
            } catch (IllegalArgumentException expected) { }
        }
    }

    @Test public void textIsBoundedAndExcludesCommandSyntax() {
        assertEquals("مرحبا 123", CompanionProtocol.validateText("مرحبا 123"));
        try {
            CompanionProtocol.validateText("hello; rm -rf /");
            fail("Command punctuation must not be accepted.");
        } catch (IllegalArgumentException expected) { }
        try {
            CompanionProtocol.validateText("x".repeat(241));
            fail("Oversized text must not be accepted.");
        } catch (IllegalArgumentException expected) { }
    }
}
