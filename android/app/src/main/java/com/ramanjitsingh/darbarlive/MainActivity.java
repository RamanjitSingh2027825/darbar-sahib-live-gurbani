package com.ramanjitsingh.darbarlive;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;
import com.ramanjitsingh.darbarlive.player.NativePlayerPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativePlayerPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
