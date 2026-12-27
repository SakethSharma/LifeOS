package com.sakethsharma.lifeos.files;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.regex.Pattern;

/**
 * Saves or shares a file the web view generated (a receipt PNG). The Android
 * web view ignores <a download> for blob: URLs, so the app hands the bytes here.
 *
 * Save: Android 10+ writes to the shared Downloads folder through MediaStore,
 * which needs no storage permission. Android 7–9 would need
 * WRITE_EXTERNAL_STORAGE for that folder, which LifeOS does not request, so
 * there the file goes to the app's own Download folder and the reply says so.
 *
 * Share: the file is written to the app cache and offered through the system
 * share sheet via the app's FileProvider.
 */
@CapacitorPlugin(name = "ReceiptFiles")
public class ReceiptFilesPlugin extends Plugin {

    private static final Pattern SAFE_NAME = Pattern.compile("^[A-Za-z0-9._-]{1,120}$");
    private static final Pattern SAFE_MIME = Pattern.compile("^[a-z]+/[a-z0-9.+-]+$");
    private static final int MAX_BYTES = 20 * 1024 * 1024;

    @PluginMethod
    public void saveToDownloads(PluginCall call) {
        byte[] data;
        String name;
        String mime;
        try {
            name = requireName(call);
            mime = requireMime(call);
            data = requireData(call);
        } catch (IllegalArgumentException e) {
            call.reject(e.getMessage(), "INVALID_INPUT");
            return;
        }

        try {
            JSObject result = new JSObject();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) {
                    call.reject("Android did not create the file in Downloads.", "SAVE_FAILED");
                    return;
                }
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) throw new IOException("No output stream");
                    out.write(data);
                } catch (IOException e) {
                    resolver.delete(uri, null, null);
                    throw e;
                }
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(uri, done, null, null);
                result.put("location", "downloads");
                result.put("displayPath", "Downloads/" + name);
            } else {
                File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) {
                    call.reject("Storage is not available on this device right now.", "STORAGE_UNAVAILABLE");
                    return;
                }
                if (!dir.exists() && !dir.mkdirs()) {
                    call.reject("Could not create the folder for the receipt.", "SAVE_FAILED");
                    return;
                }
                File file = new File(dir, name);
                writeFile(file, data);
                result.put("location", "app");
                result.put("displayPath", "Android/data/" + getContext().getPackageName() + "/files/Download/" + name);
            }
            result.put("fileName", name);
            call.resolve(result);
        } catch (IOException | SecurityException e) {
            call.reject("The receipt could not be saved: " + e.getClass().getSimpleName(), "SAVE_FAILED");
        }
    }

    @PluginMethod
    public void share(PluginCall call) {
        byte[] data;
        String name;
        String mime;
        try {
            name = requireName(call);
            mime = requireMime(call);
            data = requireData(call);
        } catch (IllegalArgumentException e) {
            call.reject(e.getMessage(), "INVALID_INPUT");
            return;
        }
        try {
            File dir = new File(getContext().getCacheDir(), "shared");
            if (!dir.exists() && !dir.mkdirs()) {
                call.reject("Could not prepare the file for sharing.", "SHARE_FAILED");
                return;
            }
            File file = new File(dir, name);
            writeFile(file, data);
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(mime);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            String title = call.getString("title", "Share");
            Intent chooser = Intent.createChooser(send, title);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(chooser);
            call.resolve();
        } catch (IOException | IllegalArgumentException | SecurityException e) {
            call.reject("Sharing is not available: " + e.getClass().getSimpleName(), "SHARE_FAILED");
        }
    }

    private static void writeFile(File file, byte[] data) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(data);
        }
    }

    private static String requireName(PluginCall call) {
        String name = call.getString("fileName");
        if (name == null || !SAFE_NAME.matcher(name).matches()) {
            throw new IllegalArgumentException("Invalid file name.");
        }
        return name;
    }

    private static String requireMime(PluginCall call) {
        String mime = call.getString("mimeType", "application/octet-stream");
        if (mime == null || !SAFE_MIME.matcher(mime).matches()) {
            throw new IllegalArgumentException("Invalid file type.");
        }
        return mime;
    }

    private static byte[] requireData(PluginCall call) {
        String base64 = call.getString("base64");
        if (base64 == null || base64.isEmpty()) {
            throw new IllegalArgumentException("No file data.");
        }
        byte[] data;
        try {
            data = Base64.decode(base64, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("File data is not valid base64.");
        }
        if (data.length == 0 || data.length > MAX_BYTES) {
            throw new IllegalArgumentException("File is empty or too large.");
        }
        return data;
    }
}
