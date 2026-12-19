package com.rafaam11.multicliwork.mobile

import androidx.lifecycle.ViewModel
import com.rafaam11.multicliwork.mobile.ui.nav.AppNav

/** Survives folding and unfolding, which recreate the activity. */
class AppViewModel : ViewModel() {
    val nav = AppNav()
}
