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
        versionCode = 1
        versionName = "1.0"
        val server = (project.findProperty("freelockServer") as String?) ?: ""
        buildConfigField("String", "SERVER", "\"$server\"")
    }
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
