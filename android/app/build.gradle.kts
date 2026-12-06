plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.freelock.app"
    compileSdk = 34
    defaultConfig {
        applicationId = "com.freelock.app"
        minSdk = 24
        targetSdk = 34
        val vc = (project.findProperty("versionCode") as String?)?.toIntOrNull() ?: 3      // the build number: every build must be higher than the one on the phones
        versionCode = vc
        versionName = "3.$vc"
        val server = (project.findProperty("freelockServer") as String?) ?: ""
        buildConfigField("String", "SERVER", "\"$server\"")
    }
    // ONE fixed signing key for every build. Android only installs an update when it is signed with the same key as the installed app
    // (a different key = "App not installed"). Replace freelock-update.jks (and these passwords) with your own and keep it private.
    signingConfigs {
        create("fl") {
            storeFile = file(System.getenv("FL_KEYSTORE") ?: "../freelock-update.jks")
            storePassword = System.getenv("FL_STORE_PASS") ?: "freelock-update"
            keyAlias = System.getenv("FL_KEY_ALIAS") ?: "freelock"
            keyPassword = System.getenv("FL_KEY_PASS") ?: "freelock-update"
        }
    }
    buildTypes { getByName("debug") { signingConfig = signingConfigs.getByName("fl") } }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
