package com.sakethsharma.lifeos.sms;

import android.Manifest;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.ContentObserver;
import android.database.Cursor;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.provider.Telephony;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/**
 * Read-only access to the SMS inbox for LifeOS's on-device transaction
 * importer. It only reads (READ_SMS), only the inbox, only within the date
 * range asked for, and only after the user has granted the permission.
 * Messages are returned to the app's own web view on this phone; nothing is
 * logged or sent anywhere from here.
 *
 * New messages: while LifeOS is running, a ContentObserver on the SMS
 * provider tells the web view "the inbox changed" (no content, no sender) so
 * it can run its incremental scan. This needs only READ_SMS — LifeOS does not
 * request RECEIVE_SMS and has no background receiver: messages that arrive
 * while the app is closed are picked up by the scan when it next opens.
 *
 * Only the "smsImport" build flavor contains this class (see
 * android/app/build.gradle); the "standard" flavor has no SMS code or permission.
 */
@CapacitorPlugin(
    name = "SmsInbox",
    permissions = { @Permission(alias = "sms", strings = { Manifest.permission.READ_SMS }) }
)
public class SmsInboxPlugin extends Plugin {

    private static final int MAX_LIMIT = 500;
    private static final int MAX_BODY_CHARS = 2000;
    /** Providers write in bursts (multi-part SMS, status updates): wait for quiet. */
    private static final long CHANGE_DEBOUNCE_MS = 4000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable notifyChanged = () -> notifyListeners("inboxChanged", new JSObject());
    private ContentObserver observer;

    /**
     * Inbox messages with from <= date <= to (epoch ms), oldest first.
     * Paged with offset/limit so large inboxes are read in small pieces.
     */
    @PluginMethod
    public void query(PluginCall call) {
        if (getPermissionState("sms") != PermissionState.GRANTED) {
            call.reject("SMS permission not granted", "PERMISSION_DENIED");
            return;
        }

        long from = Math.max(0L, call.getLong("from", 0L));
        long to = call.getLong("to", System.currentTimeMillis());
        int offset = Math.max(0, call.getInt("offset", 0));
        int limit = Math.min(MAX_LIMIT, Math.max(1, call.getInt("limit", 300)));

        if (to < from) {
            call.reject("Invalid range", "INVALID_RANGE");
            return;
        }

        ContentResolver resolver = getContext().getContentResolver();
        String[] projection = { Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE };
        String selection = Telephony.Sms.DATE + " >= ? AND " + Telephony.Sms.DATE + " <= ?";
        String[] args = { String.valueOf(from), String.valueOf(to) };

        JSArray messages = new JSArray();

        try (Cursor cursor = resolver.query(Telephony.Sms.Inbox.CONTENT_URI, projection, selection, args, Telephony.Sms.DATE + " ASC")) {
            if (cursor != null && cursor.moveToPosition(offset)) {
                int addressCol = cursor.getColumnIndex(Telephony.Sms.ADDRESS);
                int bodyCol = cursor.getColumnIndex(Telephony.Sms.BODY);
                int dateCol = cursor.getColumnIndex(Telephony.Sms.DATE);
                int count = 0;

                do {
                    String body = bodyCol >= 0 ? cursor.getString(bodyCol) : null;
                    if (body == null) continue;

                    JSObject message = new JSObject();
                    message.put("address", addressCol >= 0 && cursor.getString(addressCol) != null ? cursor.getString(addressCol) : "");
                    message.put("body", body.length() > MAX_BODY_CHARS ? body.substring(0, MAX_BODY_CHARS) : body);
                    message.put("date", dateCol >= 0 ? cursor.getLong(dateCol) : 0L);
                    messages.put(message);
                    count++;
                } while (count < limit && cursor.moveToNext());
            }
        } catch (SecurityException e) {
            call.reject("SMS permission not granted", "PERMISSION_DENIED");
            return;
        } catch (Exception e) {
            // No message content in errors or logs.
            call.reject("Could not read messages", "READ_FAILED");
            return;
        }

        JSObject result = new JSObject();
        result.put("messages", messages);
        call.resolve(result);
    }

    /**
     * Starts telling the web view when the SMS inbox changes (debounced).
     * Payload is empty on purpose: the web view reads new messages itself
     * through query(), under the same permission check.
     */
    @PluginMethod
    public void startWatching(PluginCall call) {
        if (getPermissionState("sms") != PermissionState.GRANTED) {
            call.reject("SMS permission not granted", "PERMISSION_DENIED");
            return;
        }
        if (observer == null) {
            observer = new ContentObserver(handler) {
                @Override
                public void onChange(boolean selfChange) {
                    handler.removeCallbacks(notifyChanged);
                    handler.postDelayed(notifyChanged, CHANGE_DEBOUNCE_MS);
                }
            };
            try {
                getContext().getContentResolver().registerContentObserver(Telephony.Sms.CONTENT_URI, true, observer);
            } catch (SecurityException e) {
                observer = null;
                call.reject("SMS permission not granted", "PERMISSION_DENIED");
                return;
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void stopWatching(PluginCall call) {
        unregisterObserver();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        unregisterObserver();
    }

    private void unregisterObserver() {
        handler.removeCallbacks(notifyChanged);
        if (observer != null) {
            getContext().getContentResolver().unregisterContentObserver(observer);
            observer = null;
        }
    }

    /** Opens LifeOS's page in Android Settings, for when the permission was permanently denied. */
    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }
}
