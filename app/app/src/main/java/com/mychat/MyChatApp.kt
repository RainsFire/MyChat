package com.mychat

import android.app.Application
import com.mychat.di.AppModule
import com.mychat.log.AppLogger
import com.mychat.log.CrashHandler
import com.mychat.v2.V2Repository
import com.mychat.v2.notify.V2Runtime
import dagger.hilt.android.HiltAndroidApp
import javax.inject.Inject

@HiltAndroidApp
class MyChatApp : Application() {
    @Inject lateinit var v2: V2Repository

    override fun onCreate() {
        super.onCreate()
        AppLogger.init(this)
        CrashHandler.install(this)
        AppLogger.i("MyChatApp", "Application started")
        V2Runtime.install(this, v2)
    }
}